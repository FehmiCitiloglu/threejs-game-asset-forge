import type { SceneOverrideData } from '../core/types';

export class EditorHistory {
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private readonly maxDepth: number;

  constructor(maxDepth = 60) {
    this.maxDepth = maxDepth;
  }

  clear(initialState?: SceneOverrideData): void {
    this.undoStack = initialState ? [JSON.stringify(initialState)] : [];
    this.redoStack = [];
  }

  push(state: SceneOverrideData): void {
    const serialized = JSON.stringify(state);
    if (this.undoStack.length > 0 && this.undoStack[this.undoStack.length - 1] === serialized) {
      return;
    }
    this.undoStack.push(serialized);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 1;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): SceneOverrideData | null {
    if (!this.canUndo()) return null;
    const current = this.undoStack.pop()!;
    this.redoStack.push(current);
    const prev = this.undoStack[this.undoStack.length - 1];
    return JSON.parse(prev) as SceneOverrideData;
  }

  redo(): SceneOverrideData | null {
    if (!this.canRedo()) return null;
    const next = this.redoStack.pop()!;
    this.undoStack.push(next);
    return JSON.parse(next) as SceneOverrideData;
  }
}
