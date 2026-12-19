// Synthetic nonverbal test signal. Never staged in the guest kit.
export function generated(hz = 470) {
  const pcm = Buffer.alloc(48000);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin(i*2*Math.PI*hz/48000)), i*2);
  const data = Buffer.alloc(44 + pcm.length);
  data.write("RIFF"); data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8); data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(48000, 24);
  data.writeUInt32LE(96000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write("data", 36); data.writeUInt32LE(pcm.length, 40); pcm.copy(data, 44);
  return data;
}
