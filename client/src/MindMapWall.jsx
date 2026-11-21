import { useRef, useState } from "react";
import { toPng } from "html-to-image";

const BRANCH_COLORS = ["amber", "sky", "rose", "emerald", "violet"];

function collectCollapsibleIds(branches = []) {
  const ids = [];
  const walk = (nodes) => {
    for (const n of nodes) {
      if (n.children && n.children.length > 0) {
        ids.push(n.id);
        walk(n.children);
      }
    }
  };
  walk(branches);
  return ids;
}

function PostItNode({
  node,
  colorClass,
  depth,
  index,
  collapsedMap,
  onToggleCollapse,
  onListen,
  onAsk,
}) {
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  const isCollapsed = Boolean(collapsedMap[node.id]);
  const tiltClass = index % 2 === 0 ? "tilt-left" : "tilt-right";

  return (
    <li className="mm-node-item">
      {node.relation && <span className="mm-relation-pill">{node.relation}</span>}

      <div className={`mm-postit ${colorClass} depth-${depth} ${tiltClass}`}>
        <span className="mm-pin" aria-hidden="true" />

        <div className="mm-postit-title">{node.title}</div>
        {node.meaning && <p className="mm-postit-meaning">{node.meaning}</p>}

        <div className="mm-postit-actions">
          <button
            type="button"
            className="mm-card-btn"
            title="Ders metninde bu kavrama git ve dinle"
            onClick={(e) => {
              e.stopPropagation();
              onListen(node);
            }}
          >
            Dinle
          </button>
          <button
            type="button"
            className="mm-card-btn"
            title="Bu kavramı Akıllı Hoca'ya sor"
            onClick={(e) => {
              e.stopPropagation();
              onAsk(node);
            }}
          >
            Sor
          </button>
          {hasChildren && (
            <button
              type="button"
              className="mm-card-btn collapse-btn"
              title={isCollapsed ? "Alt dalları aç" : "Alt dalları gizle"}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(node.id);
              }}
            >
              {isCollapsed ? `+${node.children.length}` : "−"}
            </button>
          )}
        </div>
      </div>

      {hasChildren && !isCollapsed && (
        <ul className="mm-children">
          {node.children.map((child, idx) => (
            <PostItNode
              key={child.id}
              node={child}
              colorClass={colorClass}
              depth={depth + 1}
              index={idx}
              collapsedMap={collapsedMap}
              onToggleCollapse={onToggleCollapse}
              onListen={onListen}
              onAsk={onAsk}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export default function MindMapWall({
  data,
  isLoading,
  error,
  hasLesson,
  onGenerate,
  onListenNode,
  onAskNode,
  onBackToLesson,
}) {
  const [zoom, setZoom] = useState(0.92);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [collapsedMap, setCollapsedMap] = useState({});

  const dragOriginRef = useRef({ x: 0, y: 0, startX: 0, startY: 0 });
  const [isExportingPng, setIsExportingPng] = useState(false);
  const exportRef = useRef(null);

  const downloadMindMapPng = async () => {
    if (!exportRef.current || isExportingPng) return;
    setIsExportingPng(true);

    try {
      const isDark =
        document.querySelector(".app-shell")?.getAttribute("data-theme") === "dark";

      const dataUrl = await toPng(exportRef.current, {
        pixelRatio: 2,
        cacheBust: true,
        backgroundColor: isDark ? "#0f172a" : "#f8fafc",
        filter: (node) => {
          if (node.classList && node.classList.contains("mm-postit-actions")) {
            return false;
          }
          return true;
        },
      });

      const safeTitle = String(data?.title || "zihin-haritasi")
        .toLowerCase()
        .replace(/[^a-z0-9çğıöşü]+/gi, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50);

      const link = document.createElement("a");
      link.download = `${safeTitle || "zihin-haritasi"}.png`;
      link.href = dataUrl;
      link.click();
    } catch (err) {
      console.error("PNG dışa aktarma hatası:", err);
      alert("Görsel oluşturulamadı, tekrar dene.");
    } finally {
      setIsExportingPng(false);
    }
  };

  const handleMouseDown = (e) => {
    if (e.target.closest("button")) return;
    setIsPanning(true);
    dragOriginRef.current = {
      x: pan.x,
      y: pan.y,
      startX: e.clientX,
      startY: e.clientY,
    };
  };

  const handleMouseMove = (e) => {
    if (!isPanning) return;
    const dx = e.clientX - dragOriginRef.current.startX;
    const dy = e.clientY - dragOriginRef.current.startY;
    setPan({
      x: dragOriginRef.current.x + dx,
      y: dragOriginRef.current.y + dy,
    });
  };

  const stopPanning = () => setIsPanning(false);

  const handleWheel = (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.08 : -0.08;
    setZoom((z) => Number(Math.min(1.5, Math.max(0.45, z + delta)).toFixed(2)));
  };

  const resetView = () => {
    setZoom(0.92);
    setPan({ x: 0, y: 0 });
  };

  const toggleCollapse = (id) => {
    setCollapsedMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const collapseAll = () => {
    if (!data?.branches) return;
    const next = {};
    for (const id of collectCollapsibleIds(data.branches)) {
      next[id] = true;
    }
    setCollapsedMap(next);
  };

  const expandAll = () => setCollapsedMap({});

  if (!hasLesson) {
    return (
      <div className="mm-empty-shell">
        <div className="mm-empty-card">
          <h3>Zihin Haritası Duvarı</h3>
          <p>
            Ders notunu yüklediğinde tüm kavramları ve aralarındaki bağlantıları duvara
            yapıştırılmış post-it aile ağacı halinde burada göreceksin.
          </p>
          <button className="quiz-start-btn" onClick={onBackToLesson}>
            Ders Yükleme Ekranına Dön
          </button>
        </div>
      </div>
    );
  }

  return (
    <section className="mm-wall-shell">
      <div className="mm-toolbar">
        <div className="mm-toolbar-left">
          <span className="mm-toolbar-title">Post-it Aile Ağacı</span>
          <span className="mm-toolbar-hint">Sürükle • Yakınlaştır • Karttan Dinle</span>
        </div>

        <div className="mm-toolbar-controls">
          <button
            type="button"
            className="mm-tool-btn"
            title="Uzaklaştır"
            onClick={() => setZoom((z) => Number(Math.max(0.45, z - 0.1).toFixed(2)))}
          >
            −
          </button>
          <span className="mm-zoom-readout">%{Math.round(zoom * 100)}</span>
          <button
            type="button"
            className="mm-tool-btn"
            title="Yakınlaştır"
            onClick={() => setZoom((z) => Number(Math.min(1.5, z + 0.1).toFixed(2)))}
          >
            +
          </button>
          <button type="button" className="mm-tool-btn" onClick={resetView}>
            Ortala
          </button>
          {data && (
            <>
              <button type="button" className="mm-tool-btn" onClick={collapseAll}>
                Topla
              </button>
              <button type="button" className="mm-tool-btn" onClick={expandAll}>
                Tümünü Aç
                <button
                type="button"
                className="mm-tool-btn export-png"
                disabled={isExportingPng}
                onClick={downloadMindMapPng}
              >
                {isExportingPng ? "Kaydediliyor..." : "PNG İndir"}
              </button>
              </button>
            </>
          )}
          <button
            type="button"
            className="mm-tool-btn primary"
            disabled={isLoading}
            onClick={() => {
              setCollapsedMap({});
              resetView();
              onGenerate();
            }}
          >
            {isLoading ? "Diziliyor..." : data ? "Yeniden Oluştur" : "Haritayı Oluştur"}
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="mm-state-box">
          <div className="mm-spinner" />
          <h4>Kavramlar Post-it Panosuna Diziliyor...</h4>
          <p>Hoca ana başlıkları, alt dalları ve kavram ilişkilerini çıkarıyor.</p>
        </div>
      ) : error ? (
        <div className="mm-state-box">
          <h4>Harita Oluşturulamadı</h4>
          <p>{error}</p>
          <button className="quiz-start-btn" style={{ maxWidth: 240 }} onClick={onGenerate}>
            Tekrar Dene
          </button>
        </div>
      ) : !data ? (
        <div className="mm-state-box">
          <h4>Duvar Hazır</h4>
          <p>Ders notundan renkli post-it aile ağacını tek tıkla oluşturabilirsin.</p>
          <button className="quiz-start-btn" style={{ maxWidth: 240 }} onClick={onGenerate}>
            Zihin Haritasını Oluştur
          </button>
        </div>
      ) : (
        <div
          className={`mm-canvas-viewport ${isPanning ? "panning" : ""}`}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={stopPanning}
          onMouseLeave={stopPanning}
          onWheel={handleWheel}
        >
          <div
            className="mm-canvas-stage"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            <div ref={exportRef} className="mm-export-target">
            <ul className="mm-tree-root">
              <li className="mm-node-item">
                <div className="mm-root-postit">
                  <span className="mm-pin root-pin" aria-hidden="true" />
                  <div className="mm-root-badge">ANA KONU</div>
                  <h3>{data.title}</h3>
                  {data.summary && <p>{data.summary}</p>}
                </div>

                <ul className="mm-children">
                  {data.branches.map((branch, bIdx) => (
                    <PostItNode
                      key={branch.id}
                      node={branch}
                      colorClass={BRANCH_COLORS[bIdx % BRANCH_COLORS.length]}
                      depth={1}
                      index={bIdx}
                      collapsedMap={collapsedMap}
                      onToggleCollapse={toggleCollapse}
                      onListen={onListenNode}
                      onAsk={onAskNode}
                    />
                  ))}
                </ul>
              </li>
            </ul>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}