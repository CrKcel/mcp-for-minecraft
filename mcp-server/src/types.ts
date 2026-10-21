export interface Op {
  x: number;
  y: number;
  z: number;
  block: string;
}

export interface PaletteEntry {
  id: string;
  hex: string;
  category: string;
  tags: string[];
}

export interface Palette {
  mc: string;
  hash: string;
  blocks: PaletteEntry[];
}

export interface PlayerState {
  inWorld: boolean;
  x?: number;
  y?: number;
  z?: number;
  eyeY?: number;
  yaw?: number;
  pitch?: number;
  dimension?: string;
  creative?: boolean;
  spectator?: boolean;
  opLevel?: number;
  reach?: number;
  singleplayer?: boolean;
  strategy?: string;
  jobActive?: boolean;
  jobId?: string | null;
  jobDone?: number;
  jobTotal?: number;
  queuedJobs?: number;
  undoAvailable?: boolean;
}

export interface JobResult {
  status: "done" | "running";
  jobId: string;
  strategy?: string;
  total?: number;
  placed?: number;
  skipped?: number;
  millis?: number;
  undoAvailable?: boolean;
  note?: string;
  done?: number;
}
