export type Segment = { color: string; tokens: number; isUsed: boolean }

// The window as /context breaks it down: the bar's segments, the tokens in
// use, and the auto-compact window they are measured against. The mod
// writes it as JSON for the statusLine script to draw.
export type Usage = { segments: Segment[]; tokens: number; window: number }
