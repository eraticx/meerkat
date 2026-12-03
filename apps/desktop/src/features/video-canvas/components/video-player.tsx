import { canvasAssetUrl } from "@meerkat/local-client";
import type { VideoAsset } from "@meerkat/protocol";
import { Download, Maximize2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface WebkitFullscreenVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
}

function formatVideoTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const remainder = whole % 60;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

const stopCanvasEvent = {
  onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
  onMouseDown: (event: React.MouseEvent) => event.stopPropagation(),
  onClick: (event: React.MouseEvent) => event.stopPropagation(),
  onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
  onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
};

/**
 * 本地 MP4 视频播放器。
 * 画布节点模式（`interactiveCanvas`）下允许在视频画面上拖动和点击选中节点，
 * 仅在播放按钮和底部控制栏上阻止画布交互；历史面板中继续使用原生控件和下载按钮。
 */
export function CanvasVideoPlayer({
  projectId,
  asset,
  className,
  interactiveCanvas = false,
  onMeasure,
}: {
  readonly projectId: string;
  readonly asset: VideoAsset;
  readonly className?: string;
  readonly interactiveCanvas?: boolean;
  readonly onMeasure?: (dimensions: { readonly width: number; readonly height: number }) => void;
}) {
  const videoRef = useRef<WebkitFullscreenVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    setPlaying(false);
    setMuted(false);
    setCurrentTime(0);
    setDuration(0);
  }, [asset.id]);

  const src = `${canvasAssetUrl(projectId, asset.id)}#t=0.001`;

  if (!interactiveCanvas) {
    return (
      <div
        className={`nodrag nopan relative overflow-hidden rounded-lg bg-black ${className ?? ""}`}
        {...stopCanvasEvent}
      >
        <video
          src={src}
          className="block size-full object-contain"
          aria-label={asset.fileName}
          controls
          playsInline
          preload="auto"
        />
        <a
          className="absolute top-2 right-2 inline-flex size-7 items-center justify-center rounded-md bg-secondary text-secondary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          href={canvasAssetUrl(projectId, asset.id, true)}
          download={asset.fileName}
          aria-label="下载视频"
          title="下载视频"
        >
          <Download className="size-3.5" />
        </a>
      </div>
    );
  }

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => {
        setPlaying(false);
      });
    } else {
      video.pause();
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  };

  const enterFullscreen = () => {
    const video = videoRef.current;
    if (!video) return;
    if (typeof video.requestFullscreen === "function") {
      void video.requestFullscreen().catch(() => {});
    } else if (typeof video.webkitEnterFullscreen === "function") {
      video.webkitEnterFullscreen();
    }
  };

  return (
    <div className={`group/video relative overflow-hidden rounded-lg bg-black ${className ?? ""}`}>
      <video
        ref={videoRef}
        src={src}
        className="pointer-events-none block size-full object-contain"
        aria-label={asset.fileName}
        playsInline
        preload="auto"
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          const nextDuration = video.duration;
          setDuration(Number.isFinite(nextDuration) ? nextDuration : 0);
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            onMeasure?.({ width: video.videoWidth, height: video.videoHeight });
          }
        }}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
      <button
        type="button"
        className={`nodrag nopan absolute top-1/2 left-1/2 inline-flex size-11 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white shadow-md transition-opacity outline-none hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-white/80 ${
          playing
            ? "opacity-0 group-hover/video:opacity-100 focus-visible:opacity-100"
            : "opacity-100"
        }`}
        aria-label={playing ? "暂停视频" : "播放视频"}
        title={playing ? "暂停视频" : "播放视频"}
        {...stopCanvasEvent}
        onClick={(event) => {
          event.stopPropagation();
          togglePlay();
        }}
      >
        {playing ? (
          <Pause className="size-5 fill-current" />
        ) : (
          <Play className="size-5 translate-x-0.5 fill-current" />
        )}
      </button>
      <div
        className="nodrag nopan absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-linear-to-t from-black/80 to-transparent px-2 pt-3 pb-1.5 text-[10px] text-white opacity-0 transition-opacity group-hover/video:opacity-100 focus-within:opacity-100"
        {...stopCanvasEvent}
      >
        <button
          type="button"
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-white/90 outline-none hover:text-white focus-visible:ring-1 focus-visible:ring-white"
          aria-label={playing ? "暂停视频" : "播放视频"}
          title={playing ? "暂停视频" : "播放视频"}
          onClick={togglePlay}
        >
          {playing ? (
            <Pause className="size-3 fill-current" />
          ) : (
            <Play className="size-3 fill-current" />
          )}
        </button>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(currentTime, duration || 0)}
          disabled={duration <= 0}
          aria-label="视频播放进度"
          className="h-1 min-w-0 flex-1 cursor-pointer accent-white disabled:cursor-default"
          onChange={(event) => {
            const nextTime = Number(event.currentTarget.value);
            if (videoRef.current && Number.isFinite(nextTime)) {
              videoRef.current.currentTime = nextTime;
              setCurrentTime(nextTime);
            }
          }}
        />
        <span className="shrink-0 tabular-nums text-white/85">
          {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
        </span>
        <button
          type="button"
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-white/90 outline-none hover:text-white focus-visible:ring-1 focus-visible:ring-white"
          aria-label={muted ? "取消静音" : "静音"}
          title={muted ? "取消静音" : "静音"}
          onClick={toggleMute}
        >
          {muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
        </button>
        <button
          type="button"
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-white/90 outline-none hover:text-white focus-visible:ring-1 focus-visible:ring-white"
          aria-label="全屏播放"
          title="全屏播放"
          onClick={enterFullscreen}
        >
          <Maximize2 className="size-3" />
        </button>
      </div>
    </div>
  );
}
