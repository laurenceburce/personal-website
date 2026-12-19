import { useEffect, useRef } from "react";

export default function WaveViewer({ moveWater }) {
  const opener = useRef(null);
  const dialog = useRef(null);
  const stage = useRef(null);
  const water = useRef(null);

  useEffect(() => {
    const panel = stage.current;
    const viewer = dialog.current;
    function fullscreenChanged() {
      if (document.fullscreenElement !== panel) viewer.close();
      else if (!viewer.open) document.exitFullscreen().catch(() => {});
    }
    panel.addEventListener("fullscreenchange", fullscreenChanged);
    return () => panel.removeEventListener("fullscreenchange", fullscreenChanged);
  }, []);

  function open() {
    dialog.current.showModal();
    moveWater(water.current);
    // The modal already fills the viewport on iPhones and on browsers
    // that decline the request to hide the browser controls.
    if (document.fullscreenEnabled && !document.fullscreenElement) {
      stage.current.requestFullscreen().catch(() => {});
    }
  }

  async function restore() {
    moveWater(null);
    if (document.fullscreenElement === stage.current) {
      await document.exitFullscreen().catch(() => {});
    }
    if (!dialog.current?.open) opener.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <button type="button" className="wave-control wave-expand" ref={opener}
        aria-label="Full screen waves" aria-haspopup="dialog" onClick={open}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4" />
        </svg>
        Full screen
      </button>
      <dialog className="wave-viewer" aria-label="Full screen waves" ref={dialog} onClose={restore}>
        <div className="wave-stage" ref={stage}>
          <div className="wave-field" ref={water} aria-hidden="true" />
          <button type="button" className="wave-control wave-exit" aria-label="Exit full screen"
            onClick={() => dialog.current.close()}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="m5 5 14 14M19 5 5 19" />
            </svg>
            Exit
          </button>
        </div>
      </dialog>
    </>
  );
}
