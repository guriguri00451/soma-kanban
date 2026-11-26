import { vi } from 'vitest'

/** jsdom の Canvas は動かないので、描画の呼び出しを記録するだけの偽の 2D コンテキスト */
export interface RecordedCall {
  name: string
  args: unknown[]
  strokeStyle: string
  fillStyle: string
  lineWidth: number
  font: string
}

export class FakeContext {
  calls: RecordedCall[] = []
  strokeStyle = ''
  fillStyle = ''
  lineWidth = 1
  lineCap: CanvasLineCap = 'butt'
  lineJoin: CanvasLineJoin = 'miter'
  font = ''
  textBaseline: CanvasTextBaseline = 'alphabetic'

  private record(name: string, args: unknown[]): void {
    this.calls.push({ name, args, strokeStyle: this.strokeStyle, fillStyle: this.fillStyle, lineWidth: this.lineWidth, font: this.font })
  }
  save(): void {
    this.record('save', [])
  }
  restore(): void {
    this.record('restore', [])
  }
  beginPath(): void {
    this.record('beginPath', [])
  }
  closePath(): void {
    this.record('closePath', [])
  }
  moveTo(x: number, y: number): void {
    this.record('moveTo', [x, y])
  }
  lineTo(x: number, y: number): void {
    this.record('lineTo', [x, y])
  }
  stroke(): void {
    this.record('stroke', [])
  }
  fill(): void {
    this.record('fill', [])
  }
  arc(...args: number[]): void {
    this.record('arc', args)
  }
  strokeRect(...args: number[]): void {
    this.record('strokeRect', args)
  }
  fillText(...args: unknown[]): void {
    this.record('fillText', args)
  }
  drawImage(...args: unknown[]): void {
    this.record('drawImage', args)
  }
  scale(x: number, y: number): void {
    this.record('scale', [x, y])
  }
  clearRect(...args: number[]): void {
    this.record('clearRect', args)
  }

  named(name: string): RecordedCall[] {
    return this.calls.filter((call) => call.name === name)
  }
}

export interface FakeCanvasEnvironment {
  /** getContext('2d') が返した偽のコンテキスト（作られた順）。canvas ごとに 1 つ */
  contexts: Map<HTMLCanvasElement, FakeContext>
  /** toBlob が返す Blob のサイズ（バイト）。呼ばれるたびに先頭から消費し、尽きたら最後の値を使う */
  blobSizes: number[]
  /** toBlob が呼ばれたときの canvas の大きさ */
  blobCanvasSizes: Array<{ width: number; height: number }>
  restore(): void
}

/** 実際のバイト列を作らずに「サイズだけ大きい Blob」を作る（18MB 超のテスト用） */
export function blobWithSize(size: number): Blob {
  const blob = new Blob(['png'], { type: 'image/png' })
  Object.defineProperty(blob, 'size', { value: size })
  return blob
}

export function installFakeCanvas(blobSizes: number[] = [3]): FakeCanvasEnvironment {
  const contexts = new Map<HTMLCanvasElement, FakeContext>()
  const environment: FakeCanvasEnvironment = {
    contexts,
    blobSizes: [...blobSizes],
    blobCanvasSizes: [],
    restore: () => vi.restoreAllMocks(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let context = contexts.get(this)
    if (!context) {
      context = new FakeContext()
      contexts.set(this, context)
    }
    return context as unknown as CanvasRenderingContext2D
  } as unknown as HTMLCanvasElement['getContext'])
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
  ) {
    environment.blobCanvasSizes.push({ width: this.width, height: this.height })
    const size = environment.blobSizes.length > 1 ? environment.blobSizes.shift()! : (environment.blobSizes[0] ?? 3)
    callback(blobWithSize(size))
  })
  return environment
}

/** ポインタ操作用。jsdom の getBoundingClientRect は常に 0 なので、表示上の位置と大きさを差し替える */
export function stubRect(element: Element, rect: { left: number; top: number; width: number; height: number }): void {
  element.getBoundingClientRect = () =>
    ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => rect }) as DOMRect
}

export function pointer(type: string, element: Element, clientX: number, clientY: number, init: PointerEventInit = {}): void {
  const event = new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true, button: 0, ...init })
  // jsdom には PointerEvent が無いので MouseEvent で代用し、pointerId だけ足す
  Object.defineProperty(event, 'pointerId', { value: 1 })
  element.dispatchEvent(event)
}
