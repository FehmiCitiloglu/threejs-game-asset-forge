import * as THREE from 'three';
import { deserializeAnimationClip, serializeAnimationClip } from '../core/overrides';
import type { SerializedAnimationClip, TrackInterpolationMode } from '../core/types';

export interface TimelineCallbacks {
  getSelectedObject: () => THREE.Object3D | null;
  selectObjectByName: (name: string) => void;
  onClipsMutated: (serializedClips: SerializedAnimationClip[]) => void;
  onPoseUpdated: () => void;
}

const KEY_TIME_EPSILON = 0.015;

export class TimelineController {
  private root: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private action: THREE.AnimationAction | null = null;

  private clips: SerializedAnimationClip[] = [];
  private modifiedClipNames = new Set<string>();
  private activeClipIndex = 0;

  public isPlaying = false;
  public autoKey = false;
  public currentTime = 0;
  private playbackSpeed = 1.0;
  private loopEnabled = true;
  private selectedKey: { nodeName: string; time: number } | null = null;

  private readonly cb: TimelineCallbacks;

  constructor(callbacks: TimelineCallbacks) {
    this.cb = callbacks;
    this.bindDOM();
  }

  public bindAsset(
    root: THREE.Object3D,
    threeClips: THREE.AnimationClip[],
    existingCustomClips: SerializedAnimationClip[]
  ): void {
    this.stopAndClear();
    this.root = root;
    this.mixer = new THREE.AnimationMixer(root);

    this.modifiedClipNames = new Set(existingCustomClips.map((c) => c.name));
    this.clips = threeClips.map((c) => serializeAnimationClip(c));

    this.activeClipIndex = 0;
    this.currentTime = 0;
    this.selectedKey = null;

    if (this.clips.length > 0) {
      this.isPlaying = true;
      this.rebuildActiveAction(true);
    } else {
      this.isPlaying = false;
    }

    this.renderUI();
  }

  public getCustomSerializedClips(): SerializedAnimationClip[] {
    return this.clips
      .filter((c) => this.modifiedClipNames.has(c.name))
      .map((c) => structuredClone(c));
  }

  public getActiveThreeClips(): THREE.AnimationClip[] {
    return this.clips.map((c) => deserializeAnimationClip(c));
  }

  public update(dt: number): void {
    if (!this.mixer || !this.isPlaying || this.clips.length === 0) return;
    const clip = this.clips[this.activeClipIndex];
    if (!clip) return;

    this.mixer.update(dt * this.playbackSpeed);
    if (this.action) {
      this.currentTime = this.action.time;
      if (!this.loopEnabled && this.currentTime >= clip.duration) {
        this.currentTime = clip.duration;
        this.setPlaying(false);
      }
    }
    this.updatePlayheadDOM();
    this.cb.onPoseUpdated();
  }

  public setPlaying(playing: boolean): void {
    if (this.clips.length === 0) {
      this.isPlaying = false;
      this.renderTransportButtons();
      return;
    }
    this.isPlaying = playing;
    if (this.action) {
      if (playing && !this.loopEnabled && this.currentTime >= this.getActiveDuration()) {
        this.seekTo(0);
      }
      this.action.paused = !playing;
      if (playing && !this.action.isRunning()) {
        this.action.play();
      }
    }
    this.renderTransportButtons();
  }

  public togglePlay(): void {
    this.setPlaying(!this.isPlaying);
  }

  public seekTo(timeSec: number): void {
    const clip = this.clips[this.activeClipIndex];
    if (!clip || !this.mixer) return;

    this.currentTime = Math.max(0, Math.min(clip.duration, timeSec));
    if (!this.action) {
      this.rebuildActiveAction(false);
    }
    if (this.action) {
      this.action.paused = false;
      this.action.play();
      this.mixer.setTime(this.currentTime);
      this.action.paused = !this.isPlaying;
    }
    this.updatePlayheadDOM();
    this.cb.onPoseUpdated();
  }

  /**
   * Blender `[I]` shortcut: Inserts or updates Position + Quaternion + Scale keyframes
   * for the currently selected object at `currentTime`. Creates a clip automatically if none exists!
   */
  public insertKeyframeForSelected(): boolean {
    const obj = this.cb.getSelectedObject();
    if (!obj || !this.root || obj === this.root) {
      return false;
    }

    if (this.clips.length === 0) {
      this.createNewClip('Idle', 2.0, false);
    }

    const clip = this.clips[this.activeClipIndex];
    if (!clip) return false;

    const t = Math.round(Math.max(0, Math.min(clip.duration, this.currentTime)) * 1000) / 1000;
    const nodeName = obj.name;

    this.upsertTrackKey(clip, nodeName, 'position', t, [
      obj.position.x,
      obj.position.y,
      obj.position.z,
    ]);
    this.upsertTrackKey(clip, nodeName, 'quaternion', t, [
      obj.quaternion.x,
      obj.quaternion.y,
      obj.quaternion.z,
      obj.quaternion.w,
    ]);
    this.upsertTrackKey(clip, nodeName, 'scale', t, [obj.scale.x, obj.scale.y, obj.scale.z]);

    this.modifiedClipNames.add(clip.name);
    this.selectedKey = { nodeName, time: t };

    this.rebuildActiveAction(this.isPlaying);
    this.seekTo(t);
    this.renderUI();
    this.cb.onClipsMutated(this.getCustomSerializedClips());
    return true;
  }

  public deleteSelectedKeyframe(): boolean {
    const clip = this.clips[this.activeClipIndex];
    if (!clip || !this.selectedKey) return false;

    const { nodeName, time } = this.selectedKey;
    let removedAny = false;

    for (const track of clip.tracks) {
      if (track.nodeName !== nodeName) continue;
      const stride = track.property === 'quaternion' ? 4 : 3;
      const idx = track.times.findIndex((kt) => Math.abs(kt - time) <= KEY_TIME_EPSILON);
      if (idx >= 0) {
        track.times.splice(idx, 1);
        track.values.splice(idx * stride, stride);
        removedAny = true;
      }
    }

    clip.tracks = clip.tracks.filter((tr) => tr.times.length > 0);

    if (removedAny) {
      this.modifiedClipNames.add(clip.name);
      this.selectedKey = null;
      this.rebuildActiveAction(false);
      this.seekTo(this.currentTime);
      this.renderUI();
      this.cb.onClipsMutated(this.getCustomSerializedClips());
    }
    return removedAny;
  }

  public createNewClip(defaultName?: string, duration = 2.0, notify = true): void {
    let idx = this.clips.length + 1;
    let name = defaultName || `Action_${String(idx).padStart(2, '0')}`;
    while (this.clips.some((c) => c.name === name)) {
      idx++;
      name = `Action_${String(idx).padStart(2, '0')}`;
    }

    const newClip: SerializedAnimationClip = {
      name,
      duration,
      tracks: [],
    };
    this.clips.push(newClip);
    this.modifiedClipNames.add(name);
    this.activeClipIndex = this.clips.length - 1;
    this.currentTime = 0;
    this.isPlaying = false;
    this.selectedKey = null;

    this.rebuildActiveAction(false);
    this.renderUI();

    if (notify) {
      this.cb.onClipsMutated(this.getCustomSerializedClips());
    }
  }

  public deleteActiveClip(): void {
    const clip = this.clips[this.activeClipIndex];
    if (!clip) return;

    this.modifiedClipNames.delete(clip.name);
    this.clips.splice(this.activeClipIndex, 1);
    this.activeClipIndex = Math.max(0, this.clips.length - 1);
    this.currentTime = 0;
    this.isPlaying = false;
    this.selectedKey = null;

    this.rebuildActiveAction(false);
    this.renderUI();
    this.cb.onClipsMutated(this.getCustomSerializedClips());
  }

  private upsertTrackKey(
    clip: SerializedAnimationClip,
    nodeName: string,
    property: 'position' | 'quaternion' | 'scale',
    time: number,
    tupleValues: number[]
  ): void {
    let track = clip.tracks.find((tr) => tr.nodeName === nodeName && tr.property === property);
    if (!track) {
      track = {
        nodeName,
        property,
        interpolation: 'linear',
        times: [],
        values: [],
      };
      clip.tracks.push(track);
    }

    const stride = property === 'quaternion' ? 4 : 3;
    const existingIdx = track.times.findIndex((t) => Math.abs(t - time) <= KEY_TIME_EPSILON);
    const rounded = tupleValues.map((v) => Math.round(v * 10000) / 10000);

    if (existingIdx >= 0) {
      track.times[existingIdx] = time;
      for (let k = 0; k < stride; k++) {
        track.values[existingIdx * stride + k] = rounded[k];
      }
      return;
    }

    // Insert keeping times sorted ascending
    let insertAt = track.times.findIndex((t) => t > time);
    if (insertAt < 0) insertAt = track.times.length;

    track.times.splice(insertAt, 0, time);
    track.values.splice(insertAt * stride, 0, ...rounded);
  }

  private rebuildActiveAction(autoPlay: boolean): void {
    if (!this.mixer) return;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    this.action = null;

    const clipData = this.clips[this.activeClipIndex];
    if (!clipData) return;

    const threeClip = deserializeAnimationClip(clipData);
    this.action = this.mixer.clipAction(threeClip);
    this.action.setLoop(
      this.loopEnabled ? THREE.LoopRepeat : THREE.LoopOnce,
      this.loopEnabled ? Infinity : 1
    );
    this.action.clampWhenFinished = !this.loopEnabled;
    this.action.play();
    this.mixer.setTime(Math.min(this.currentTime, clipData.duration));
    this.action.paused = !autoPlay;
  }

  private getActiveDuration(): number {
    return this.clips[this.activeClipIndex]?.duration ?? 2.0;
  }

  private stopAndClear(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.action = null;
    this.isPlaying = false;
  }

  private bindDOM(): void {
    document.getElementById('tl-clip-select')?.addEventListener('change', (e) => {
      this.activeClipIndex = Number((e.target as HTMLSelectElement).value) || 0;
      this.currentTime = 0;
      this.selectedKey = null;
      this.rebuildActiveAction(this.isPlaying);
      this.renderUI();
    });

    document.getElementById('tl-btn-new-clip')?.addEventListener('click', () => {
      this.setPlaying(false);
      this.createNewClip();
    });

    document.getElementById('tl-btn-del-clip')?.addEventListener('click', () => {
      this.deleteActiveClip();
    });

    document.getElementById('tl-btn-play')?.addEventListener('click', () => {
      this.togglePlay();
    });

    document.getElementById('tl-btn-stop')?.addEventListener('click', () => {
      this.setPlaying(false);
      this.seekTo(0);
    });

    document.getElementById('tl-btn-autokey')?.addEventListener('click', () => {
      this.autoKey = !this.autoKey;
      this.renderTransportButtons();
    });

    document.getElementById('tl-btn-insert-key')?.addEventListener('click', () => {
      this.setPlaying(false);
      this.insertKeyframeForSelected();
    });

    document.getElementById('tl-btn-delete-key')?.addEventListener('click', () => {
      this.deleteSelectedKeyframe();
    });

    document.getElementById('tl-scrubber')?.addEventListener('input', (e) => {
      this.setPlaying(false);
      const val = Number((e.target as HTMLInputElement).value);
      this.seekTo(val);
    });

    document.getElementById('tl-duration-input')?.addEventListener('change', (e) => {
      const clip = this.clips[this.activeClipIndex];
      if (!clip) return;
      const nextDur = Math.max(0.2, Math.min(30, Number((e.target as HTMLInputElement).value) || 2));
      clip.duration = nextDur;
      this.modifiedClipNames.add(clip.name);
      if (this.currentTime > nextDur) this.currentTime = nextDur;
      this.rebuildActiveAction(this.isPlaying);
      this.renderUI();
      this.cb.onClipsMutated(this.getCustomSerializedClips());
    });

    document.getElementById('tl-interp-select')?.addEventListener('change', (e) => {
      const clip = this.clips[this.activeClipIndex];
      if (!clip) return;
      const mode = (e.target as HTMLSelectElement).value as TrackInterpolationMode;
      for (const tr of clip.tracks) {
        tr.interpolation = mode;
      }
      this.modifiedClipNames.add(clip.name);
      this.rebuildActiveAction(this.isPlaying);
      this.cb.onClipsMutated(this.getCustomSerializedClips());
    });

    document.getElementById('tl-loop-toggle')?.addEventListener('change', (e) => {
      this.loopEnabled = (e.target as HTMLInputElement).checked;
      this.rebuildActiveAction(this.isPlaying);
    });

    document.getElementById('tl-speed-select')?.addEventListener('change', (e) => {
      this.playbackSpeed = Number((e.target as HTMLSelectElement).value) || 1.0;
    });
  }

  public renderUI(): void {
    const selectEl = document.getElementById('tl-clip-select') as HTMLSelectElement | null;
    const durInput = document.getElementById('tl-duration-input') as HTMLInputElement | null;
    const scrubber = document.getElementById('tl-scrubber') as HTMLInputElement | null;
    const delClipBtn = document.getElementById('tl-btn-del-clip') as HTMLButtonElement | null;
    const delKeyBtn = document.getElementById('tl-btn-delete-key') as HTMLButtonElement | null;
    const interpSelect = document.getElementById('tl-interp-select') as HTMLSelectElement | null;

    if (selectEl) {
      selectEl.innerHTML = '';
      if (this.clips.length === 0) {
        const opt = document.createElement('option');
        opt.value = '-1';
        opt.textContent = '(No Clips — Click + Clip or Press I)';
        selectEl.appendChild(opt);
      } else {
        this.clips.forEach((c, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          const editedTag = this.modifiedClipNames.has(c.name) ? ' *' : '';
          opt.textContent = `${c.name}${editedTag} (${c.duration.toFixed(1)}s)`;
          selectEl.appendChild(opt);
        });
        selectEl.value = String(this.activeClipIndex);
      }
    }

    const activeClip = this.clips[this.activeClipIndex];
    const dur = activeClip?.duration ?? 2.0;

    if (durInput) {
      durInput.value = dur.toFixed(1);
      durInput.disabled = !activeClip;
    }

    if (scrubber) {
      scrubber.max = String(dur);
      scrubber.step = '0.01';
      scrubber.value = String(Math.min(this.currentTime, dur));
      scrubber.disabled = !activeClip;
    }

    if (interpSelect && activeClip && activeClip.tracks.length > 0) {
      interpSelect.value = activeClip.tracks[0].interpolation;
    }

    if (delClipBtn) delClipBtn.disabled = !activeClip;
    if (delKeyBtn) delKeyBtn.disabled = !this.selectedKey;

    this.renderTransportButtons();
    this.renderDopeSheet();
    this.updatePlayheadDOM();
  }

  private renderTransportButtons(): void {
    const playBtn = document.getElementById('tl-btn-play');
    if (playBtn) {
      playBtn.textContent = this.isPlaying ? '⏸ Pause' : '▶ Play';
      playBtn.classList.toggle('btn-active', this.isPlaying);
    }

    const autoBtn = document.getElementById('tl-btn-autokey');
    if (autoBtn) {
      autoBtn.classList.toggle('autokey-on', this.autoKey);
    }
  }

  private renderDopeSheet(): void {
    const container = document.getElementById('tl-dopesheet-rows');
    if (!container) return;
    container.innerHTML = '';

    const clip = this.clips[this.activeClipIndex];
    if (!clip || clip.tracks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dopesheet-empty';
      empty.textContent =
        'Bir alt parça seçip gizmo ile hareket ettirin ve [I] tuşuna (veya "+ Key [I]") basarak keyframe ekleyin.';
      container.appendChild(empty);
      return;
    }

    // Group keyframe timestamps per unique nodeName
    const nodeTimes = new Map<string, number[]>();
    for (const tr of clip.tracks) {
      let arr = nodeTimes.get(tr.nodeName);
      if (!arr) {
        arr = [];
        nodeTimes.set(tr.nodeName, arr);
      }
      for (const t of tr.times) {
        if (!arr.some((existing) => Math.abs(existing - t) <= KEY_TIME_EPSILON)) {
          arr.push(t);
        }
      }
    }

    for (const [nodeName, times] of nodeTimes.entries()) {
      times.sort((a, b) => a - b);

      const row = document.createElement('div');
      row.className = 'dopesheet-row';

      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'dopesheet-node-btn';
      label.textContent = nodeName;
      label.title = `Select ${nodeName}`;
      label.addEventListener('click', () => this.cb.selectObjectByName(nodeName));

      const lane = document.createElement('div');
      lane.className = 'dopesheet-lane';
      lane.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).classList.contains('dopesheet-key')) return;
        const rect = lane.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        this.setPlaying(false);
        this.seekTo(ratio * clip.duration);
      });

      for (const kt of times) {
        const pct = Math.max(0, Math.min(100, (kt / Math.max(0.01, clip.duration)) * 100));
        const diamond = document.createElement('button');
        diamond.type = 'button';
        diamond.className = 'dopesheet-key';
        if (
          this.selectedKey &&
          this.selectedKey.nodeName === nodeName &&
          Math.abs(this.selectedKey.time - kt) <= KEY_TIME_EPSILON
        ) {
          diamond.classList.add('selected');
        }
        diamond.style.left = `${pct}%`;
        diamond.title = `${nodeName} @ ${kt.toFixed(2)}s`;
        diamond.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.setPlaying(false);
          this.selectedKey = { nodeName, time: kt };
          this.cb.selectObjectByName(nodeName);
          this.seekTo(kt);
          this.renderUI();
        });
        lane.appendChild(diamond);
      }

      row.append(label, lane);
      container.appendChild(row);
    }
  }

  private updatePlayheadDOM(): void {
    const dur = this.getActiveDuration();
    const scrubber = document.getElementById('tl-scrubber') as HTMLInputElement | null;
    if (scrubber && document.activeElement !== scrubber) {
      scrubber.value = String(Math.min(this.currentTime, dur));
    }

    const timeLabel = document.getElementById('tl-time-readout');
    if (timeLabel) {
      const frame = Math.round(this.currentTime * 30);
      timeLabel.textContent = `${this.currentTime.toFixed(2)}s / ${dur.toFixed(1)}s (F${frame})`;
    }

    const playheadLine = document.getElementById('tl-playhead-line');
    if (playheadLine) {
      const pct = Math.max(0, Math.min(100, (this.currentTime / Math.max(0.01, dur)) * 100));
      playheadLine.style.left = `calc(150px + (100% - 162px) * ${pct / 100})`;
    }
  }
}
