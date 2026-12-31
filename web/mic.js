// The AudioContext resamples the device to 16 kHz. Send one 80 ms PCM frame at a time.
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.pcm = new Int16Array(1280)
    this.index = 0
    this.port.onmessage = () => {
      this.done = true
      this.port.postMessage(this.pcm.slice(0, this.index).buffer)
    }
  }
  process(inputs) {
    if (this.done) return false
    for (const value of inputs[0][0] || []) {
      this.pcm[this.index++] = Math.round(Math.min(1, Math.max(-1, value)) * 32767)
      if (this.index === this.pcm.length) {
        this.port.postMessage(this.pcm.buffer, [this.pcm.buffer])
        this.pcm = new Int16Array(1280)
        this.index = 0
      }
    }
    return true
  }
}
registerProcessor('microphone', Microphone)
