/* Public Linux WebRTC AudioProcessing API. Generated samples in, samples out.
 * This is a comparator for the native APM boundary, not a Skydive audio path. */
#include <webrtc/modules/audio_processing/include/audio_processing.h>

#include <array>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>

namespace {
constexpr int rate = 16000;
constexpr int block = rate / 100;
constexpr int frames = 220;
constexpr int noise_only_frames = 180;
constexpr double tau = 6.283185307179586;

void check(int code) {
  if (code != webrtc::AudioProcessing::kNoError)
    throw std::runtime_error("WebRTC processing failed: " + std::to_string(code));
}

double rms(double power, unsigned count) { return std::sqrt(power / count); }
}  // namespace

int main() try {
  std::unique_ptr<webrtc::AudioProcessing> pass(webrtc::AudioProcessing::Create());
  std::unique_ptr<webrtc::AudioProcessing> filtered(webrtc::AudioProcessing::Create());
  if (!pass || !filtered) throw std::runtime_error("WebRTC could not create APM");
  check(pass->Initialize());
  check(filtered->Initialize());
  auto* ns = filtered->noise_suppression();
  check(ns->set_level(webrtc::NoiseSuppression::kHigh));
  check(ns->Enable(true));

  webrtc::StreamConfig mono(rate, 1, false);
  std::array<float, block> input{}, unchanged{}, output{};
  const float* in = input.data();
  float* reference = unchanged.data();
  float* dest = output.data();
  uint32_t random = 0x9d18371b;
  double input_noise = 0, output_noise = 0, output_tone = 0, pass_error = 0;
  double tone_in_phase = 0, tone_quadrature = 0;
  unsigned noise_count = 0, tone_count = 0;

  for (int i = 0; i < frames; ++i) {
    for (int j = 0; j < block; ++j) {
      random = random * 1664525u + 1013904223u;
      float sample = .03f * ((random >> 8) / 8388608.0f - 1.0f);
      if (i >= noise_only_frames) sample += .15f * std::sin(tau * 440 * (i * block + j) / rate);
      input[j] = sample;
    }
    check(pass->ProcessStream(&in, mono, mono, &reference));
    check(filtered->ProcessStream(&in, mono, mono, &dest));
    for (int j = 0; j < block; ++j) {
      if (!std::isfinite(output[j])) throw std::runtime_error("Invalid output sample");
      pass_error += std::abs(input[j] - unchanged[j]);
      if (i >= 100 && i < noise_only_frames) {
        input_noise += input[j] * input[j];
        output_noise += output[j] * output[j];
        ++noise_count;
      } else if (i >= noise_only_frames + 5) {
        output_tone += output[j] * output[j];
        const double phase = tau * 440 * (i * block + j) / rate;
        tone_in_phase += output[j] * std::sin(phase);
        tone_quadrature += output[j] * std::cos(phase);
        ++tone_count;
      }
    }
  }

  const double in_rms = rms(input_noise, noise_count);
  const double out_rms = rms(output_noise, noise_count);
  const double tone_rms = rms(output_tone, tone_count);
  const double fundamental = 2 * std::hypot(tone_in_phase, tone_quadrature) / tone_count;
  const double reference_error = pass_error / (frames * block);
  if (!(in_rms > 0.01 && out_rms < in_rms * .95 &&
        fundamental > .08 && fundamental < .2 && reference_error < .00001))
    throw std::runtime_error("APM did not reduce generated noise while preserving a tone");

  std::cout << std::setprecision(7)
            << "{\"audio_frames\":" << frames << ",\"generated_input_noise_rms\":" << in_rms
            << ",\"filtered_noise_rms\":" << out_rms << ",\"filtered_tone_rms\":" << tone_rms
            << ",\"filtered_440_hz_amplitude\":" << fundamental
            << ",\"bypass_mean_error\":" << reference_error << "}\n";
} catch (const std::exception& e) {
  std::cerr << e.what() << '\n';
  return 1;
}
