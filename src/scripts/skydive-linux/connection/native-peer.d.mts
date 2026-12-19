import type { NativeCallbacks } from "./receiver.mts";

export type ChannelPlan = Readonly<{
  id: number;
  label: string;
  ordered: boolean;
  audioPT: number;
  videoPT: number;
  direction: "sendonly" | "sendrecv";
}>;

export type MediaSample = { audio: number; video: number };
export function monotonicNs(): bigint;
export function validPCM(pcm: unknown): pcm is Uint8Array;
export function editorKey(name: unknown): "ArrowLeft" | "ArrowRight" | "Home" | "End" |
  "Backspace" | "Delete" | "Escape" | undefined;
export type SurfaceEdit = Readonly<{ kind: "click"; x: number; y: number } |
  { kind: "insert"; text: string } | { kind: "key"; name: string }>;

export class NativePeer {
  constructor(signal: AbortSignal);
  readonly closed: boolean;
  prepare(plan: ChannelPlan): Promise<MediaSample & {media: string[]; width: number; height: number}>;
  gather(callbacks: Pick<NativeCallbacks, "message" | "transportReady" | "transportFailed"> &
    { gathered(): void }): Promise<void>;
  gatherLoopback(callbacks: Parameters<NativePeer["gather"]>[0]): Promise<void>;
  offer(): Promise<RTCSessionDescriptionInit>;
  applyDescription(description: RTCSessionDescriptionInit): Promise<void>;
  checkMedia(): Promise<{ videoFrames: number; audioSamples: number; distinctCodes: number; ordered: boolean;
    visualMatch: boolean; speechMatch: boolean; modalitiesDistinct: boolean }>;
  checkVoice(): Promise<Awaited<ReturnType<NativePeer["checkMedia"]>> &
    { instructionMatch: boolean; expectedFrames: number }>;
  startSyntheticVoice(spoken: () => void, ended?: () => void): Promise<boolean>;
  continueToCalculator(): Promise<boolean>;
  startMicrophone(): Promise<boolean>;
  writeMicrophone(pcm: Uint8Array): Promise<boolean | "late">;
  stopMicrophone(): Promise<void>;
  presentCalculatorFrame(pixels: Uint8Array, notify: (ms: number) => void, acquired?: bigint): Promise<boolean>;
  manualClip(pcm: Uint8Array): Promise<boolean>;
  challenge(): Promise<void>;
  surface(generation: number, kind: "activate" | "interrupt"): Promise<boolean>;
  surface(generation: number, kind: "edit", action: SurfaceEdit): Promise<boolean>;
  surface(generation: number, kind: "band"): Promise<Uint8Array | false>;
  compare(digits: string): Promise<boolean>;
  send(frame: Uint8Array | string, current?: () => boolean): Promise<void>;
  requestClose(frame: string): Promise<void>;
  sample(): Promise<MediaSample & { standby?: MediaSample; pictureReferences?: number }>;
  close(): Promise<void>;
}
