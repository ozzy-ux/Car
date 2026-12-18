import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Compass, Moon, Navigation, Sunset } from 'lucide-react';
import {
  MidnightScene,
  type CameraMode,
  type RouteMode,
  type TelemetrySnapshot,
  type TimeOfDay,
} from './scene/MidnightScene';
import { TRACK_SECTIONS, type TrackSection } from './track/circuitData';

const ROUTE_OPTIONS: Array<{ id: RouteMode; label: string }> = [
  { id: 'tour', label: 'All Branches' },
  { id: 'main', label: 'Main Loop' },
  { id: 'shortcut', label: 'Shortcut' },
  { id: 'highroad', label: 'High Road' },
];

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<MidnightScene | null>(null);

  const [mode, setMode] = useState<CameraMode>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('autostart') === '1' ? 'drive' : 'orbit';
  });
  const [routeMode, setRouteMode] = useState<RouteMode>('tour');
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>('night');
  const [activeSection, setActiveSection] = useState<string>('start');
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [stats, setStats] = useState<{ lengthKm: string; climbMeters: number }>({
    lengthKm: '2.8',
    climbMeters: 19,
  });
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>({
    speedKmh: 210,
    boosting: false,
    activeSegment: 'Start',
  });
  const [contextLost, setContextLost] = useState<boolean>(false);

  useEffect(() => {
    document.body.dataset.state = mode;
  }, [mode]);

  useEffect(() => {
    const mount = mountRef.current;
    const minimap = minimapRef.current;
    if (!mount || !minimap) return;

    const scene = new MidnightScene({
      container: mount,
      minimapCanvas: minimap,
      onTelemetry: (snap) => setTelemetry(snap),
      onContextLostChange: (lost) => setContextLost(lost),
    });
    sceneRef.current = scene;
    setStats(scene.getStats());

    if (new URLSearchParams(window.location.search).get('autostart') === '1') {
      scene.setMode('drive');
    }

    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'KeyH') {
        setDockCollapsed((prev) => !prev);
      } else if (e.code === 'KeyO') {
        handleOverview();
      } else if (e.code === 'KeyV') {
        handleDrive();
      } else if (e.code === 'KeyT') {
        setTimeOfDay((prev) => {
          const next = prev === 'night' ? 'dusk' : 'night';
          sceneRef.current?.setTimeOfDay(next);
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleOverview = () => {
    setMode('orbit');
    setActiveSection('overview');
    sceneRef.current?.focusOverview();
  };

  const handleDrive = () => {
    setMode('drive');
    sceneRef.current?.setMode('drive');
  };

  const handleRouteChange = (nextRoute: RouteMode) => {
    setRouteMode(nextRoute);
    sceneRef.current?.setRouteMode(nextRoute);
  };

  const handleTimeChange = (nextTod: TimeOfDay) => {
    setTimeOfDay(nextTod);
    sceneRef.current?.setTimeOfDay(nextTod);
  };

  const handleSectionJump = (section: TrackSection) => {
    setActiveSection(section.id);
    if (section.id === 'shortcut' && mode === 'drive') {
      setRouteMode('shortcut');
    } else if (section.id === 'highroad' && mode === 'drive') {
      setRouteMode('highroad');
    }
    sceneRef.current?.jumpToSection(section);
  };

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#060a16]">
      {/* Isolated WebGL mount container */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Fallback card if WebGL context is lost */}
      {contextLost && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#060a16]/95 p-6">
          <div className="max-w-sm rounded-xl border border-[#93a7cc]/25 bg-[#0a1022] p-6 text-center">
            <h2 className="font-display text-lg font-bold text-[#e8f1ff]">
              3D Viewport Paused
            </h2>
            <p className="mt-2 text-sm text-[#93a7cc]">
              Graphics context was interrupted by the browser. Reload the page to restore the circuit view.
            </p>
          </div>
        </div>
      )}

      {/* Semantic HUD Overlay (pointer-events pass-through except interactive controls) */}
      <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-3 sm:p-5">
        {/* Top Row: Clean Unboxed Title + Corner Minimap */}
        <div className="flex items-start justify-between gap-4">
          <div className="pointer-events-none select-none">
            <h1 className="font-display text-lg sm:text-xl font-bold tracking-tight text-[#e8f1ff] drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
              Midnight Circuit
            </h1>
            <div className="mt-0.5 flex items-center gap-2 text-xs font-medium text-[#93a7cc] font-telemetry">
              <span>{stats.lengthKm} km</span>
              <span aria-hidden="true">·</span>
              <span>{stats.climbMeters} m climb</span>
              {mode === 'drive' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#22d3ee]">{telemetry.activeSegment}</span>
                </>
              )}
            </div>
          </div>

          <div className="pointer-events-none rounded-xl border border-[#93a7cc]/25 bg-[#070b18]/88 p-1.5 shadow-lg">
            <canvas
              ref={minimapRef}
              aria-label="Circuit minimap"
              className="block h-[92px] w-[92px] sm:h-[112px] sm:w-[112px]"
            />
          </div>
        </div>

        {/* Bottom Collapsible Control Dock */}
        <div className="flex flex-col items-center">
          {/* Drive Speedometer Readout sitting cleanly above dock */}
          {mode === 'drive' && (
            <div
              className={`mb-2.5 flex items-baseline gap-2.5 rounded-xl border border-[#93a7cc]/25 bg-[#070b18]/90 px-4 py-2 shadow-lg transition-transform duration-200 ${
                dockCollapsed ? 'translate-y-2' : ''
              }`}
              data-testid="speed-hud"
            >
              <span className="font-telemetry text-2xl sm:text-3xl font-bold tracking-tight text-[#e8f1ff]">
                {telemetry.speedKmh}
              </span>
              <span className="text-xs font-medium text-[#93a7cc]">km/h</span>
              {telemetry.boosting && (
                <span className="ml-1 font-display text-xs font-bold tracking-wider text-[#a3ff3c]">
                  BOOST
                </span>
              )}
            </div>
          )}

          {/* Collapse / Expand Handle */}
          <button
            type="button"
            onClick={() => setDockCollapsed((prev) => !prev)}
            aria-expanded={!dockCollapsed}
            className="pointer-events-auto mb-1.5 inline-flex items-center gap-1.5 rounded-t-lg border border-b-0 border-[#93a7cc]/25 bg-[#070b18]/92 px-3 py-1 text-[11px] font-semibold text-[#93a7cc] transition-colors hover:text-[#e8f1ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22d3ee]"
          >
            {dockCollapsed ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Show Controls</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Hide Controls</span>
              </>
            )}
          </button>

          {/* Main Horizontal Dock */}
          <div
            className={`pointer-events-auto w-full max-w-[960px] rounded-xl border border-[#93a7cc]/25 bg-[#070b18]/92 p-2 shadow-2xl transition-all duration-200 ${
              dockCollapsed
                ? 'pointer-events-none translate-y-[120%] opacity-0'
                : 'translate-y-0 opacity-100'
            }`}
          >
            {/* Primary row: Camera Modes + Drive Route Selector + Control Hint */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#93a7cc]/15">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleOverview}
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22d3ee] ${
                    mode === 'orbit'
                      ? 'bg-[#22d3ee] text-[#04101a]'
                      : 'border border-[#93a7cc]/25 text-[#e8f1ff] hover:border-[#22d3ee]/60'
                  }`}
                >
                  <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Overview</span>
                </button>
                <button
                  type="button"
                  onClick={handleDrive}
                  data-start="true"
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22d3ee] ${
                    mode === 'drive'
                      ? 'bg-[#22d3ee] text-[#04101a]'
                      : 'border border-[#93a7cc]/25 text-[#e8f1ff] hover:border-[#22d3ee]/60'
                  }`}
                >
                  <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Drive</span>
                </button>

                <div className="ml-1 flex items-center rounded-lg border border-[#93a7cc]/20 bg-[#0b1224] p-0.5">
                  <button
                    type="button"
                    onClick={() => handleTimeChange('night')}
                    aria-pressed={timeOfDay === 'night'}
                    className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22d3ee] ${
                      timeOfDay === 'night'
                        ? 'bg-[#1e293b] text-[#22d3ee]'
                        : 'text-[#93a7cc] hover:text-[#e8f1ff]'
                    }`}
                  >
                    <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Night</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTimeChange('dusk')}
                    aria-pressed={timeOfDay === 'dusk'}
                    className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22d3ee] ${
                      timeOfDay === 'dusk'
                        ? 'bg-[#f97316] text-[#04101a] font-semibold'
                        : 'text-[#93a7cc] hover:text-[#e8f1ff]'
                    }`}
                  >
                    <Sunset className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Dusk</span>
                  </button>
                </div>
              </div>

              {mode === 'drive' ? (
                <div className="flex items-center gap-1 overflow-x-auto scrollbar-none">
                  {ROUTE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleRouteChange(opt.id)}
                      className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22d3ee] ${
                        routeMode === opt.id
                          ? 'bg-[#f97316] text-[#04101a] font-semibold'
                          : 'text-[#93a7cc] hover:bg-[#131c33] hover:text-[#e8f1ff]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="hidden sm:block text-[11px] font-medium text-[#93a7cc]">
                  Drag Orbit · Scroll Zoom · Select Sector
                </div>
              )}
            </div>

            {/* Section Quick-Jump Row */}
            <div className="mt-2 flex items-center gap-1.5 overflow-x-auto scrollbar-none">
              {TRACK_SECTIONS.map((sec) => {
                const isActive = activeSection === sec.id && mode === 'orbit';
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => handleSectionJump(sec)}
                    className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22d3ee] ${
                      isActive
                        ? 'border border-[#22d3ee] bg-[#22d3ee]/15 text-[#22d3ee]'
                        : 'border border-[#93a7cc]/20 text-[#cbd8f0] hover:border-[#93a7cc]/45 hover:bg-[#10182e]'
                    }`}
                  >
                    {sec.label}
                  </button>
                );
              })}
            </div>
          </div>

          {mode === 'drive' && !dockCollapsed && (
            <div className="mt-1.5 text-[11px] font-medium text-[#93a7cc]/90">
              A / D or Arrow Keys Steer · H Hide Controls
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
