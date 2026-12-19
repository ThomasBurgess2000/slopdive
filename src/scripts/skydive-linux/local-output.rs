//! PCM adapter for the local GStreamer test. The existing playback audit
//! owns the two null devices. All calls come from one event-loop thread.
use std::cell::RefCell;

const RATE: u32 = 48_000;
const BLOCK: u32 = RATE / 100;
#[path = "native-playback.rs"]
mod playback;

thread_local! {
    static DEVICE: RefCell<Option<(playback::Audit, playback::Session)>> = const { RefCell::new(None) };
}

#[no_mangle]
pub extern "C" fn local_open() {
    let mut output = playback::Audit::new();
    let session = output.start();
    DEVICE.with(|d| assert!(d.replace(Some((output, session))).is_none()));
}

/// Safety: data must point to one block of 480 aligned, signed 16-bit samples.
#[no_mangle]
pub unsafe extern "C" fn local_render(data: *const i16, count: usize) {
    assert_eq!(count, BLOCK as usize);
    let samples = std::slice::from_raw_parts(data, count);
    DEVICE.with(|d| {
        let mut owner = d.borrow_mut();
        let (output, session) = owner.as_mut().unwrap();
        output.render(*session, samples);
    });
}

#[no_mangle]
pub extern "C" fn local_mute() {
    DEVICE.with(|d| {
        let mut owner = d.borrow_mut();
        let (output, session) = owner.as_mut().unwrap();
        output.stop(*session);
    });
}

#[no_mangle]
pub extern "C" fn local_finish() {
    let (output, _) = DEVICE.with(|d| d.take().unwrap());
    let t = output.verify();
    println!(r#"{{"event":"pcm","active":{},"control":{},"silent":{},"leaked":{}}}"#,
             t.active, t.tail, t.silent, t.leaked);
}
