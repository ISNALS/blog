declare module 'aplayer' {
  export interface APlayerAudio {
    name: string;
    artist?: string;
    url: string;
    cover?: string;
    lrc?: string;
    theme?: string;
  }

  export interface APlayerOptions {
    container: HTMLElement;
    audio: APlayerAudio[] | (() => APlayerAudio[]);
    autoplay?: boolean;
    theme?: string;
    loop?: 'all' | 'one' | 'none';
    order?: 'list' | 'random';
    preload?: 'auto' | 'metadata' | 'none';
    volume?: number;
    mutex?: boolean;
    lrcType?: 0 | 1 | 2 | 3;
    listFolded?: boolean;
    listMaxHeight?: string;
    fixed?: boolean;
    mini?: boolean;
    storage?: { enable: boolean; key?: string };
  }

  export default class APlayer {
    constructor(options: APlayerOptions);
    on(event: string, handler: (...args: unknown[]) => void): void;
    play(): void;
    pause(): void;
    toggle(): void;
    skipBack(): void;
    skipForward(): void;
    destroy(): void;
    audio: HTMLAudioElement;
  }
}

declare module 'aplayer/dist/APlayer.min.css';
