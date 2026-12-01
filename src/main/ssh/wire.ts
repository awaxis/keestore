/** The encoding shared by OpenSSH's key files and the agent protocol: big-endian numbers, strings with their length. */
export class Reader {
  private at = 0
  constructor(private readonly data: Buffer) {}

  get offset(): number {
    return this.at
  }
  get left(): number {
    return this.data.length - this.at
  }
  bytes(n: number): Buffer {
    if (n > this.left) throw new RangeError('ERR_TRUNCATED')
    this.at += n
    return this.data.subarray(this.at - n, this.at)
  }
  byte(): number {
    return this.bytes(1)[0]
  }
  uint32(): number {
    return this.bytes(4).readUInt32BE()
  }
  string(): Buffer {
    return this.bytes(this.uint32())
  }
  text(): string {
    return this.string().toString('utf8')
  }
  /** What was read since `from`. */
  since(from: number): Buffer {
    return this.data.subarray(from, this.at)
  }
}

export const uint32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}

export function string(value: Uint8Array | string): Buffer {
  const b = typeof value === 'string' ? Buffer.from(value) : value
  return Buffer.concat([uint32(b.length), b])
}
