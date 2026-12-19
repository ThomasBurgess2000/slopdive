//! LiveKit Linux desktop capture with either a raw sink or a private WebRTC pair.
mod transport;

use libwebrtc::{
    desktop_capturer::{CaptureError, DesktopCaptureSourceType, DesktopCapturer, DesktopCapturerOptions},
    native::yuv_helper,
    peer_connection_factory::native::PeerConnectionFactoryExt,
    prelude::*,
    video_source::native::NativeVideoSource,
    video_stream::native::NativeVideoStream,
};
use std::{env, fs, process::Command, sync::mpsc, time::Duration};
use tokio::time::{sleep, timeout};
use tokio_stream::StreamExt;

const W: u32 = 640;
const H: u32 = 360;
const COLORS: [(&str, [u8; 3]); 3] = [
    ("#ff0000", [82, 90, 240]),
    ("#00ff00", [145, 54, 34]),
    ("#0000ff", [41, 240, 110]),
];

fn check_display() {
    let managed = matches!(env::args().nth(1).as_deref(), Some("--managed" | "--session"));
    let host = fs::read_to_string("/proc/sys/kernel/hostname").unwrap();
    let auth_root = if managed {
        assert_eq!(host.trim(), "skydive-fixture");
        let home = env::var("HOME").unwrap();
        assert_eq!(home, env::var("TMPDIR").unwrap());
        assert!(home.starts_with("/tmp/condux-display-proof-"));
        home
    } else {
        assert_eq!(host.trim(), "local-video");
        assert_eq!(env::var("HOME").unwrap(), "/tmp/home");
        "/tmp".to_owned()
    };
    assert!(env::var_os("WAYLAND_DISPLAY").is_none());
    let net = fs::read_to_string("/proc/net/dev").unwrap();
    let interfaces: Vec<_> = net.lines()
        .filter_map(|line| line.split_once(':').map(|p| p.0.trim()))
        .collect();
    assert_eq!(interfaces, ["lo"]);
    let display = env::var("DISPLAY").unwrap();
    let id: u32 = display.strip_prefix(':').unwrap().parse().unwrap();
    let pid: u32 = fs::read_to_string(format!("/tmp/.X{id}-lock")).unwrap().trim().parse().unwrap();
    let cmd = fs::read_to_string(format!("/proc/{pid}/cmdline")).unwrap();
    let args: Vec<_> = cmd.split('\0').collect();
    assert_eq!(args[0].rsplit('/').next(), Some("Xvfb"));
    assert_eq!(args[1], display);
    assert!(args.contains(&"640x360x24"));
    let auth = env::var("XAUTHORITY").unwrap();
    assert!(auth.starts_with(&format!("{auth_root}/xvfb-run.")) && args.contains(&auth.as_str()));
    println!("isolated Xvfb {display} {W}x{H} network={interfaces:?}");
}

// Include every visible sample in all three planes. Padding bytes are not pixels.
fn color_error(buffer: &I420Buffer, expected: [u8; 3]) -> u8 {
    assert_eq!((buffer.width(), buffer.height()), (W, H));
    let (y, u, v) = buffer.data();
    let (sy, su, sv) = buffer.strides();
    let planes = [(y, sy, W, H), (u, su, W / 2, H / 2), (v, sv, W / 2, H / 2)];
    let mut max_error = 0;
    for ((plane, stride, width, height), value) in planes.into_iter().zip(expected) {
        for row in 0..height {
            let start = (row * stride) as usize;
            let line = &plane[start..start + width as usize];
            for pixel in line {
                max_error = max_error.max(pixel.abs_diff(value));
            }
        }
    }
    max_error
}

type Capture = Result<(i32, i32, u32, Vec<u8>), CaptureError>;
struct Display {
    screen: DesktopCapturer,
    recv: mpsc::Receiver<Capture>,
}

impl Display {
    fn start() -> Self {
        check_display();
        let options = DesktopCapturerOptions::new(DesktopCaptureSourceType::Screen);
        let mut screen = DesktopCapturer::new(options).expect("no desktop capturer");
        let screens = screen.get_source_list();
        assert_eq!(screens.len(), 1, "only the generated screen may be present");
        let (send, recv) = mpsc::channel();
        screen.start_capture(screens.first().cloned(), move |result| {
            let frame = result.map(|f| (f.width(), f.height(), f.stride(), f.data().to_vec()));
            let _ = send.send(frame);
        });
        Self { screen, recv }
    }

    async fn capture(&mut self, color: &str, expected: [u8; 3]) -> VideoFrame<I420Buffer> {
        let painted = Command::new("/usr/bin/xsetroot").args(["-solid", color]).status().unwrap();
        assert!(painted.success());
        sleep(Duration::from_millis(100)).await;
        self.screen.capture_frame();
        let (w, h, stride, bgra) = self.recv.recv_timeout(Duration::from_secs(2)).unwrap().unwrap();
        assert_eq!((w, h), (W as i32, H as i32));
        assert!(stride >= 4 * W && bgra.len() >= (stride * H) as usize);
        let mut buffer = I420Buffer::new(W, H);
        let (sy, su, sv) = buffer.strides();
        let (y, u, v) = buffer.data_mut();
        yuv_helper::argb_to_i420(&bgra, stride, y, sy, u, su, v, sv, w, h);
        assert!(color_error(&buffer, expected) <= 2, "incorrect captured pixels for {color}");
        VideoFrame::new(VideoRotation::VideoRotation0, buffer)
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut display = Display::start();
    let factory = PeerConnectionFactory::default();
    let source = NativeVideoSource::new(VideoResolution { width: W, height: H }, true);
    let track = factory.create_video_track("local-display", source.clone());
    match env::args().nth(1).as_deref() {
        Some("--transport") => return transport::run(&mut display, &factory, source, track).await,
        Some(mode @ ("--av" | "--playback" | "--managed" | "--session")) => {
            return transport::av::run(&mut display, &factory, source, track, mode).await;
        }
        Some(other) => panic!("unknown test {other}"),
        None => {}
    }

    let mut sink = NativeVideoStream::new(track);
    let mut last_us = 0;
    for (color, expected) in COLORS {
        let frame = display.capture(color, expected).await;
        assert!(source.capture_frame(&frame), "dropped frame");
        let received = timeout(Duration::from_secs(2), sink.next()).await.unwrap().unwrap();
        let output = received.buffer.as_i420().expect("expected I420");
        assert!(color_error(output, expected) <= 2);
        assert!(output.data() == frame.buffer.data(), "track changed the I420 planes");
        assert!(received.timestamp_us > last_us);
        last_us = received.timestamp_us;
        let (y, u, v) = output.data();
        println!("source={color} track={:?} timestamp_us={last_us}", [y[0], u[0], v[0]]);
    }
    sink.close();
    println!("NATIVE_VIDEO_PASS captures=3 accepted=3 sink_matches=3");
}
