// Inspect top-level MP4 boxes as they arrive. A phone may put moov after
// hundreds of MB of media data. Keep only the current box header.
export class Mp4Header {
  private header = new Uint8Array(16)
  private filled = 0
  private needed = 16
  private first = true
  private skip = 0
  private movie = false
  private media = false
  private needsPayload = false

  // A private upload can span several requests, including a split box header.
  constructor(state?: ReturnType<Mp4Header['snapshot']>) {
    if (state) Object.assign(this, state, { header: new Uint8Array(state.header) })
  }

  snapshot() {
    const { filled, needed, first, skip, movie, media, needsPayload } = this
    return { header: this.header.buffer.slice(0), filled, needed, first, skip, movie, media, needsPayload }
  }

  write(chunk: Uint8Array) {
    let offset = 0
    while (offset < chunk.length) {
      if (this.skip) {
        const skipped = Math.min(this.skip, chunk.length - offset)
        offset += skipped
        this.skip -= skipped
        this.needsPayload = false
        continue
      }
      const length = Math.min(this.needed - this.filled, chunk.length - offset)
      this.header.set(chunk.subarray(offset, offset + length), this.filled)
      offset += length
      this.filled += length
      if (this.filled < this.needed) break
      const view = new DataView(this.header.buffer)
      let size = view.getUint32(0)
      const name = String.fromCharCode(...this.header.subarray(4, 8))
      if (this.first) {
        const brand = String.fromCharCode(...this.header.subarray(8, 12))
        if (
          name !== 'ftyp' ||
          size % 4 ||
          size < 16 ||
          !/^(isom|iso[1-9]|mp4[12]|avc1|hvc1|M4V |MSNV|dash|msdh|cmfc)$/.test(brand)
        )
          return false
        this.first = false
      } else {
        if (size === 1) {
          if (this.filled === 8) {
            this.needed = 16
            continue
          }
          if (view.getUint32(8)) return false
          size = view.getUint32(12)
        } else if (size === 0) {
          size = Infinity
          this.needsPayload = (name === 'mdat' && !this.media) || (name === 'moov' && !this.movie)
        }
        if (size < this.filled) return false
        if (size > this.filled && name === 'moov') this.movie = true
        if (size > this.filled && name === 'mdat') this.media = true
      }
      this.skip = size - this.filled
      this.filled = 0
      this.needed = 8
    }
    return true
  }

  valid() {
    return (
      this.movie && this.media && !this.filled && !this.needsPayload && (!this.skip || this.skip === Infinity)
    )
  }
}

// Matroska shares the EBML signature. Match the WebM DocType inside the
// declared header and the Segment marker immediately after it. All three
// fields can span chunks, and the declared header size is untrusted.
const ebml = [0x1a, 0x45, 0xdf, 0xa3]
const webm = [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]
const segment = [0x18, 0x53, 0x80, 0x67]

export class WebmHeader {
  private offset = 0
  private width = 0
  private size = 0
  private matched = 0

  constructor(state?: ReturnType<WebmHeader['snapshot']>) {
    if (state) Object.assign(this, state)
  }

  snapshot() {
    const { offset, width, size, matched } = this
    return { offset, width, size, matched }
  }

  write(chunk: Uint8Array) {
    for (let i = 0; i < chunk.length; i++) {
      const pos = this.offset++
      const value = chunk[i]
      if (pos < 4) {
        if (value !== ebml[pos]) return false
      } else if (pos === 4) {
        if (!value) return false
        // The leading bit of an EBML size gives the width of the field.
        this.width = Math.clz32(value) - 23
        this.size = value & (0xff >>> this.width)
      } else if (pos < 4 + this.width) {
        this.size = this.size * 256 + value
      } else {
        const relative = pos - (4 + this.width + this.size)
        if (relative < 0) {
          if (this.matched < webm.length) {
            this.matched = value === webm[this.matched] ? this.matched + 1 : Number(value === webm[0])
          } else {
            const skip = Math.min(-relative - 1, chunk.length - i - 1)
            this.offset += skip
            i += skip
          }
        } else if (relative < segment.length) {
          if (this.matched !== webm.length || value !== segment[relative]) return false
        } else {
          this.offset += chunk.length - i - 1
          return true
        }
      }
    }
    return true
  }

  valid() {
    return this.matched === webm.length && this.offset >= 4 + this.width + this.size + segment.length + 2
  }
}
