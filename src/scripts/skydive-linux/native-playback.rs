//! Single-owner PCM output for the isolated native peer. Only the virtual
//! device names below are permitted. No system ALSA configuration is loaded.
use std::ffi::{c_int, c_void, CStr};
use std::fs;
use std::io::Write;
use std::time::Instant;

use super::{BLOCK, RATE};

const SAMPLES: usize = BLOCK as usize;
const SILENCE: [i16; SAMPLES] = [0; SAMPLES];
const OUTPUT: &str = "output.raw";
const CONTROL: &str = "control.raw";

// Linux x86-64 libasound. Both PCM devices have a null slave. Their taps
// persist only until the private tmpfs disappears with this invocation.
#[link(name = "asound")]
extern "C" {
    fn snd_pcm_open(pcm: *mut *mut c_void, name: *const i8, stream: c_int, mode: c_int) -> c_int;
    fn snd_pcm_set_params(pcm: *mut c_void, format: c_int, access: c_int, channels: u32,
                          rate: u32, resample: c_int, latency_us: u32) -> c_int;
    fn snd_pcm_writei(pcm: *mut c_void, data: *const c_void, frames: usize) -> isize;
    fn snd_pcm_drop(pcm: *mut c_void) -> c_int;
    fn snd_pcm_prepare(pcm: *mut c_void) -> c_int;
    fn snd_pcm_close(pcm: *mut c_void) -> c_int;
}

struct Device(*mut c_void);

impl Device {
    fn open(name: &CStr) -> Self {
        let mut raw = std::ptr::null_mut();
        // SAFETY: CStr is terminated, and only a successful open yields an
        // owned handle. S16_LE, interleaved, mono, 20 ms, nonblocking playback.
        unsafe {
            assert_eq!(snd_pcm_open(&mut raw, name.as_ptr(), 0, 1), 0);
            let device = Self(raw);
            assert_eq!(snd_pcm_set_params(raw, 2, 3, 1, RATE, 0, 20_000), 0);
            device
        }
    }

    fn write(&mut self, samples: &[i16]) {
        assert_eq!(samples.len(), SAMPLES);
        // SAFETY: ALSA copies this complete slice before returning. Partial
        // writes fail the test. Never queue a retry across a stop.
        let written = unsafe { snd_pcm_writei(self.0, samples.as_ptr().cast(), samples.len()) };
        assert_eq!(written, SAMPLES as isize, "incomplete PCM output");
    }

    fn discard(&mut self) {
        // SAFETY: this owner serializes write, drop, prepare and close.
        unsafe {
            assert_eq!(snd_pcm_drop(self.0), 0);
            assert_eq!(snd_pcm_prepare(self.0), 0);
        }
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        // SAFETY: sole owner of the open PCM handle. Do not drain on teardown.
        unsafe {
            snd_pcm_drop(self.0);
            snd_pcm_close(self.0);
        }
    }
}

#[derive(Copy, Clone, Eq, PartialEq)]
pub struct Session(u64);

struct Playback {
    output: Device,
    session: Session,
    muted: bool,
}

impl Playback {
    fn start(&mut self) -> Session {
        assert!(self.muted);
        self.session = Session(self.session.0.checked_add(1).unwrap());
        self.muted = false;
        self.session
    }

    fn render(&mut self, session: Session, samples: &[i16]) {
        if session == self.session {
            self.output.write(if self.muted { &SILENCE } else { samples });
        }
    }

    fn stop(&mut self, session: Session) {
        if session != self.session || self.muted {
            return;
        }
        self.muted = true;
        self.output.discard();
        self.output.write(&SILENCE);
    }
}

struct Span {
    start: usize,
    stop: Option<usize>,
    output_start: usize,
}

// The control gets the same received PCM and transport shutdown, but no
// application mute. Compare the bytes ALSA actually accepted for both devices.
pub struct Audit {
    playback: Playback,
    control: Device,
    raw: Vec<u8>,
    spans: Vec<Span>,
}

#[derive(Default)]
pub struct Totals {
    pub active: usize,
    pub tail: usize,
    pub silent: usize,
    pub leaked: usize,
}

impl Audit {
    pub fn new() -> Self {
        // The managed launcher creates a fresh TMPDIR per child, even when
        // restarting inside the same namespace. check_display validates it.
        let root = std::env::temp_dir();
        let path = root.join("virtual-pcm.conf");
        assert_eq!(std::env::var_os("ALSA_CONFIG_PATH").unwrap(), path);
        assert!(!std::path::Path::new("/dev/snd").exists());
        let mut config = fs::File::create_new(path).unwrap();
        for (name, path) in [("speaker", OUTPUT), ("control", CONTROL)] {
            let path = root.join(path);
            let path = path.to_str().unwrap();
            writeln!(config, "pcm.{name} {{ type file slave.pcm {{ type null }} file \"{path}\" format \"raw\" }}").unwrap();
        }
        drop(config);
        Self {
            playback: Playback { output: Device::open(c"speaker"), session: Session(0), muted: true },
            control: Device::open(c"control"),
            raw: Vec::new(),
            spans: Vec::new(),
        }
    }

    pub fn start(&mut self) -> Session {
        let old = self.playback.session;
        let session = self.playback.start();
        if !self.spans.is_empty() {
            // Neither a late packet nor a late shutdown from the previous
            // session can affect the new one.
            self.playback.render(old, &[12345; SAMPLES]);
            self.playback.stop(old);
        }
        let start = self.raw.len();
        let output_start = start + self.spans.len() * SAMPLES * 2;
        self.spans.push(Span { start, stop: None, output_start });
        session
    }

    pub fn render(&mut self, session: Session, samples: &[i16]) {
        self.playback.render(session, samples);
        self.control.write(samples);
        self.raw.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
    }

    pub fn stop(&mut self, session: Session) {
        let span = self.spans.last_mut().unwrap();
        let first = span.stop.is_none();
        let start = Instant::now();
        self.playback.stop(session);
        span.stop.get_or_insert(self.raw.len());
        if first {
            println!("PCM mute session={} first_zero_write_us={}",
                     session.0, start.elapsed().as_micros());
        }
    }

    pub fn verify(self) -> Totals {
        drop(self.playback);
        drop(self.control);
        let root = std::env::temp_dir();
        let control = fs::read(root.join(CONTROL)).unwrap();
        let output = fs::read(root.join(OUTPUT)).unwrap();
        assert!(control == self.raw, "transport-only tap did not preserve decoded PCM");
        assert_eq!(output.len(), control.len() + self.spans.len() * SAMPLES * 2);
        let mut total = Totals::default();
        for (i, span) in self.spans.iter().enumerate() {
            let stop = span.stop.unwrap();
            let end = self.spans.get(i + 1).map_or(control.len(), |next| next.start);
            let out_end = self.spans.get(i + 1).map_or(output.len(), |next| next.output_start);
            let cut = span.output_start + stop - span.start;
            let active = &output[span.output_start..cut];
            assert!(active == &control[span.start..stop], "stream changed before stop");
            assert!(active.chunks_exact(2).any(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs() > 1000));
            let tail = control[stop..end].chunks_exact(2).filter(|s| *s != [0, 0]).count();
            assert!(tail > SAMPLES, "transport-only control never reproduced a tail");
            assert!(control[stop..stop + SAMPLES * 2].iter().any(|b| *b != 0),
                    "expected live control audio in first block after stop");
            let leaked = output[cut..out_end].chunks_exact(2).filter(|s| *s != [0, 0]).count();
            assert_eq!(leaked, 0, "nonzero output after stop");
            total.active += active.len() / 2;
            total.tail += tail;
            total.silent += (out_end - cut) / 2;
            total.leaked += leaked;
            println!("PCM session={} active_samples={} control_tail_samples={tail} silent_samples={} leaked={leaked}",
                     i + 1, active.len() / 2, (out_end - cut) / 2);
        }
        total
    }
}
