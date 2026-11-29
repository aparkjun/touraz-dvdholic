'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Camera, X, MapPin, MoreHorizontal } from 'lucide-react';
import axios from '@/lib/axiosConfig';
import { useTranslation } from 'react-i18next';
import useBackButtonClose from '@/lib/useBackButtonClose';
import FastImg from '@/components/FastImg';

/**
 * 관광공모전(사진) 수상작 갤러리 스트립.
 * - areaCode 가 있으면 해당 광역 지자체 필터, 없으면 전체 최신.
 * - 클릭 시 라이트박스로 원본 이미지 + 촬영지 + 작가 + 상격 표시.
 * - 저작권 Type1 이 아닌 경우도 소셜 공유 방지 목적에서 다운로드/우클릭 차단.
 *
 * 백엔드 엔드포인트: GET /api/v1/cine-trip/photos
 *   query: areaCode | lDongRegnCd | q | limit
 */
export default function PhotoGalleryStrip({ areaCode = null, keyword = null, limit = 12, title = '수상작 포토스팟', layout = 'rail' }) {
  const { i18n } = useTranslation();
  const isForeign = i18n.language && (i18n.language.startsWith('en') || i18n.language.startsWith('ja') || i18n.language.startsWith('zh') || i18n.language.startsWith('pt') || i18n.language.startsWith('ne'));

  const [photos, setPhotos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activePhoto, setActivePhoto] = useState(null);
  const [infoId, setInfoId] = useState(null);
  const [fullInfo, setFullInfo] = useState(false);
  const isScreen = layout === 'screen';

  // 가로 스트립 윈도잉: 처음 일부만 그리고, 끝까지 스크롤하면 더 그린다.
  // (limit=0/대량 응답을 한 번에 DOM 에 올리면 WebView 렌더가 느려지는 것을 방지)
  const STRIP_WINDOW = 18;
  const railRef = useRef(null);
  const [visibleCount, setVisibleCount] = useState(STRIP_WINDOW);

  // 라이트박스 이미지 줌/팬 상태. 사진이 바뀔 때마다 1배 / 가운데로 리셋.
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const pinchRef = useRef(null); // 핀치 제스처 시작 거리/줌
  const dragRef = useRef(null);  // 드래그 시작 좌표 + 시작 시점 pan
  const lastTapRef = useRef(0);
  const isInteractingRef = useRef(false); // 트랜지션 비활성화 트리거
  const [, forceTick] = useState(0);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [activePhoto?.contentId]);

  // 라이트박스가 열린 상태에서 브라우저/모바일 "뒤로 가기" 가 페이지 이동이 아닌
  // 라이트박스 닫기로 동작하도록 history 항목을 관리한다.
  useBackButtonClose(!!activePhoto, () => setActivePhoto(null));

  useEffect(() => {
    if (!isScreen || !activePhoto) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') setActivePhoto(null);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [isScreen, activePhoto]);

  useEffect(() => {
    if (zoom <= 1.001) setPan({ x: 0, y: 0 });
  }, [zoom]);

  const clampZoom = (z) => Math.max(1, Math.min(5, z));

  const handleWheel = (e) => {
    e.preventDefault();
    const delta = -e.deltaY * 0.003;
    setZoom((z) => clampZoom(z + delta));
  };

  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      const [t1, t2] = [e.touches[0], e.touches[1]];
      const dx = t1.clientX - t2.clientX;
      const dy = t1.clientY - t2.clientY;
      pinchRef.current = { dist: Math.hypot(dx, dy), zoom };
      isInteractingRef.current = true;
      forceTick((n) => n + 1);
    } else if (e.touches.length === 1 && zoom > 1) {
      dragRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        panX: pan.x,
        panY: pan.y,
        touch: true,
      };
      isInteractingRef.current = true;
      forceTick((n) => n + 1);
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length === 2 && pinchRef.current) {
      e.preventDefault();
      const [t1, t2] = [e.touches[0], e.touches[1]];
      const dx = t1.clientX - t2.clientX;
      const dy = t1.clientY - t2.clientY;
      const dist = Math.hypot(dx, dy);
      setZoom(clampZoom(pinchRef.current.zoom * (dist / pinchRef.current.dist)));
    } else if (e.touches.length === 1 && dragRef.current?.touch && zoom > 1) {
      e.preventDefault();
      setPan({
        x: dragRef.current.panX + (e.touches[0].clientX - dragRef.current.x),
        y: dragRef.current.panY + (e.touches[0].clientY - dragRef.current.y),
      });
    }
  };

  const handleTouchEnd = (e) => {
    if (e.touches.length < 2) pinchRef.current = null;
    if (e.touches.length < 1) dragRef.current = null;
    if (!pinchRef.current && !dragRef.current) {
      isInteractingRef.current = false;
      forceTick((n) => n + 1);
    }
  };

  const handleMouseDown = (e) => {
    if (zoom > 1 && e.button === 0) {
      e.preventDefault();
      dragRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: pan.x,
        panY: pan.y,
        touch: false,
      };
      isInteractingRef.current = true;
      forceTick((n) => n + 1);
    }
  };

  const handleMouseMove = (e) => {
    if (dragRef.current && !dragRef.current.touch) {
      setPan({
        x: dragRef.current.panX + (e.clientX - dragRef.current.x),
        y: dragRef.current.panY + (e.clientY - dragRef.current.y),
      });
    }
  };

  const handleMouseUp = (e) => {
    if (dragRef.current && !dragRef.current.touch) {
      // 드래그 직후 mouseup 이 outer 오버레이로 버블되어 라이트박스가 닫히는 것 방지.
      e?.stopPropagation?.();
      dragRef.current = null;
      isInteractingRef.current = false;
      forceTick((n) => n + 1);
    }
  };

  const handleImageAreaClick = (e) => {
    e.stopPropagation();
    const now = Date.now();
    if (now - lastTapRef.current < 300) {
      if (zoom > 1) {
        setZoom(1);
      } else {
        setZoom(2.5);
      }
    }
    lastTapRef.current = now;
  };

  useEffect(() => {
    let alive = true;
    const wantAll = !limit || limit <= 0;

    const buildUrl = (lim) => {
      const params = new URLSearchParams();
      params.set('limit', String(lim));
      if (keyword) params.set('q', keyword);
      else if (areaCode) params.set('areaCode', String(areaCode));
      return `/api/v1/cine-trip/photos?${params.toString()}`;
    };

    (async () => {
      setLoading(true);
      try {
        // 1단계: 작은 첫 페이지(STRIP_WINDOW)만 빠르게 받아 즉시 표시.
        //         (limit=0 전량 응답은 모바일에서 수백~수천 건 JSON 전송이 느려
        //          그게 끝날 때까지 스켈레톤만 보이는 게 체감 지연의 원인이었다.)
        const firstLim = wantAll ? STRIP_WINDOW : limit;
        const res = await axios.get(buildUrl(firstLim));
        const payload = res?.data?.data ?? [];
        const firstList = Array.isArray(payload) ? payload : [];
        if (alive) {
          setPhotos(firstList);
          setLoading(false);
        }

        // 2단계: 전량(limit=0)을 백그라운드로 받아 나머지를 채운다(스크롤용).
        if (wantAll && alive) {
          try {
            const resAll = await axios.get(buildUrl(0));
            const allPayload = resAll?.data?.data ?? [];
            const allList = Array.isArray(allPayload) ? allPayload : [];
            if (alive && allList.length > firstList.length) setPhotos(allList);
          } catch {
            /* 첫 페이지만으로도 동작 — 무시 */
          }
        }
      } catch (e) {
        console.error('[photo-gallery] fetch failed:', e?.message || e);
        if (alive) {
          setPhotos([]);
          setLoading(false);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [areaCode, keyword, limit]);

  // 목록이 새로 오면 윈도우 초기화
  useEffect(() => {
    setVisibleCount(STRIP_WINDOW);
  }, [photos]);

  useEffect(() => {
    if (!isScreen) return undefined;
    const onScroll = () => {
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 480) {
        setVisibleCount((c) => (c < photos.length ? Math.min(c + STRIP_WINDOW, photos.length) : c));
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [isScreen, photos.length]);

  const handleRailScroll = (e) => {
    const el = e.currentTarget;
    if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 240) {
      setVisibleCount((c) => (c < photos.length ? Math.min(c + STRIP_WINDOW, photos.length) : c));
    }
  };

  if (!loading && photos.length === 0) {
    return null;
  }

  // KTO 관광공모전(수상작 사진) 서비스는 영문판이 존재하지 않는 한국 특화 데이터라,
  // 영어 모드에서는 섹션 자체를 숨겨 한국어 사진 설명/수상 정보가 외국인 사용자에게
  // 그대로 노출되는 것을 막는다. (ㄴ 정책)
  if (isForeign) return null;

  return (
    <section style={isScreen ? { margin: 0 } : { marginTop: 32, marginBottom: 24 }}>
      <style>{`
        .pgs-card img {
          transition: transform 0.18s ease-out;
          transform: scale(1);
        }
        @media (hover: hover) and (pointer: fine) {
          .pgs-card:hover img,
          .pgs-card:focus-visible img {
            transform: scale(1.18);
          }
        }
        .pgs-screen {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: clamp(48px, 8vh, 88px);
          padding: 28px 0 96px;
        }
        .pgs-screen-slide {
          position: relative;
          width: min(880px, calc(100vw - 48px));
          scroll-margin-top: 84px;
        }
        .pgs-screen-mat {
          position: relative;
          aspect-ratio: 3 / 2;
          padding: 16px;
          border-radius: 18px;
          background:
            linear-gradient(#141418, #101014) padding-box,
            linear-gradient(145deg, rgba(251,191,36,0.55), rgba(255,255,255,0.16) 42%, rgba(148,163,184,0.22)) border-box;
          border: 1px solid transparent;
          box-shadow:
            0 1px 0 rgba(255,255,255,0.06) inset,
            0 28px 64px rgba(0,0,0,0.42);
        }
        .pgs-screen-open {
          display: block;
          width: 100%;
          height: 100%;
          padding: 0;
          border: 0;
          border-radius: 8px;
          background: transparent;
          cursor: zoom-in;
        }
        .pgs-screen-mat img {
          width: 100%;
          height: 100%;
          object-fit: contain;
          display: block;
          border-radius: 8px;
          background: #070709;
          pointer-events: none;
        }
        .pgs-full {
          position: fixed;
          inset: 0;
          z-index: 2000;
          background: #000;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: zoom-out;
        }
        .pgs-full img {
          max-width: 100%;
          max-height: 100%;
          object-fit: contain;
          cursor: default;
        }
        .pgs-full-close,
        .pgs-full-more {
          position: absolute;
          top: max(12px, env(safe-area-inset-top, 0px));
          z-index: 2;
          width: 44px;
          height: 44px;
          border-radius: 22px;
          border: 1px solid rgba(255,255,255,0.28);
          background: rgba(10,10,15,0.72);
          color: #fff;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          backdrop-filter: blur(10px);
        }
        .pgs-full-close {
          right: max(12px, env(safe-area-inset-right, 0px));
        }
        .pgs-full-more {
          right: calc(max(12px, env(safe-area-inset-right, 0px)) + 56px);
        }
        .pgs-full-more.is-on {
          background: rgba(255,255,255,0.94);
          color: #111;
          border-color: rgba(255,255,255,0.94);
        }
        .pgs-screen-index {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 12px;
          margin: 16px 0 0;
          font-size: 11px;
          letter-spacing: 0.24em;
          color: rgba(226,232,240,0.62);
          font-variant-numeric: tabular-nums;
        }
        .pgs-screen-rule {
          width: 32px;
          height: 1px;
          background: rgba(251,191,36,0.5);
        }
        .pgs-screen-more {
          position: absolute;
          top: 12px;
          right: 12px;
          z-index: 4;
          width: 40px;
          height: 40px;
          border-radius: 20px;
          border: 1px solid rgba(255,255,255,0.28);
          background: rgba(10,10,15,0.72);
          color: #fff;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          backdrop-filter: blur(10px);
        }
        .pgs-screen-more.is-on {
          background: rgba(255,255,255,0.94);
          color: #111;
          border-color: rgba(255,255,255,0.94);
        }
        .pgs-screen-info {
          position: fixed;
          left: 0;
          right: 0;
          bottom: max(16px, env(safe-area-inset-bottom, 0px));
          z-index: 30;
          display: flex;
          justify-content: center;
          padding: 0 16px;
          pointer-events: none;
        }
        .pgs-screen-caption {
          pointer-events: auto;
          width: min(520px, 100%);
          max-height: min(46dvh, 360px);
          overflow: auto;
          padding: 18px 18px 16px;
          border-radius: 18px;
          background: rgba(12,12,16,0.94);
          border: 1px solid rgba(251,191,36,0.28);
          box-shadow: 0 18px 48px rgba(0,0,0,0.45);
          color: #e2e8f0;
          text-align: left;
        }
      `}</style>
      {!isScreen && (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          marginBottom: 8,
        }}
      >
        <Camera size={20} style={{ color: '#f59e0b' }} />
        <h3 style={{ fontSize: 18, fontWeight: 700, color: '#fff', margin: 0, textAlign: 'center' }}>
          {title}
        </h3>
      </div>
      )}

      {!isScreen && !loading && photos.length > 0 && (
        <div
          style={{
            textAlign: 'center',
            marginBottom: 12,
            fontSize: 15,
            fontWeight: 700,
            color: '#ef4444',
            letterSpacing: '-0.01em',
          }}
          aria-live="polite"
        >
          {`관광공모전 수상 사진 · 총 ${photos.length}점`}
        </div>
      )}

      <div
        ref={railRef}
        className={isScreen ? 'pgs-screen' : 'js-drag-scroll'}
        onScroll={handleRailScroll}
        style={isScreen ? undefined : {
          display: 'flex',
          gap: 12,
          overflowX: 'auto',
          paddingBottom: 8,
        }}
      >
        {loading
          ? Array.from({ length: isScreen ? 1 : 6 }).map((_, i) => (
              <div
                key={i}
                style={{
                  flex: '0 0 auto',
                  width: isScreen ? 'min(880px, calc(100vw - 48px))' : 200,
                  height: isScreen ? 'auto' : 140,
                  aspectRatio: isScreen ? '3 / 2' : undefined,
                  borderRadius: isScreen ? 18 : 12,
                  background: 'linear-gradient(90deg, #1a1a1a 0%, #2a2a2a 50%, #1a1a1a 100%)',
                  backgroundSize: '200% 100%',
                  animation: 'cinetrip-shimmer 1.5s infinite',
                }}
              />
            ))
          : isScreen
          ? photos.slice(0, visibleCount).map((p, idx) => {
              const slideId = p.contentId || idx;
              const infoOpen = infoId === slideId;
              return (
              <article key={slideId} className="pgs-screen-slide">
                <div className="pgs-screen-mat">
                  <button
                    type="button"
                    className="pgs-screen-open"
                    aria-label={`${p.title || '관광 사진'} 전체 화면`}
                    onClick={() => {
                      setFullInfo(false);
                      setActivePhoto(p);
                    }}
                  >
                    <FastImg
                      src={p.imageUrl || p.thumbnailUrl}
                      fallbackSrc={p.thumbnailUrl}
                      mode="full"
                      alt=""
                      draggable={false}
                      onContextMenu={(e) => e.preventDefault()}
                      onDragStart={(e) => e.preventDefault()}
                    />
                  </button>
                  <button
                    type="button"
                    className={`pgs-screen-more${infoOpen ? ' is-on' : ''}`}
                    aria-label={infoOpen ? '설명 닫기' : '설명'}
                    aria-pressed={infoOpen}
                    onClick={(e) => {
                      e.stopPropagation();
                      setInfoId((cur) => (cur === slideId ? null : slideId));
                    }}
                  >
                    <MoreHorizontal size={20} />
                  </button>
                </div>
                <p className="pgs-screen-index" aria-hidden="true">
                  <span>{String(idx + 1).padStart(2, '0')}</span>
                  <span className="pgs-screen-rule" />
                  <span>{String(photos.length).padStart(2, '0')}</span>
                </p>
                <AnimatePresence>
                  {infoOpen && (
                    <motion.div
                      key="info"
                      className="pgs-screen-info"
                      initial={{ opacity: 0, y: 18 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 18 }}
                      transition={{ duration: 0.2, ease: 'easeOut' }}
                    >
                      <div className="pgs-screen-caption">
                        <PhotoInfo photo={p} />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </article>
              );
            })
          : photos.slice(0, visibleCount).map((p, idx) => (
              <motion.button
                key={p.contentId || idx}
                type="button"
                onClick={() => setActivePhoto(p)}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, delay: Math.min(idx * 0.04, 0.35) }}
                className="pgs-card"
                style={{
                  flex: '0 0 auto',
                  width: 200,
                  height: 140,
                  borderRadius: 12,
                  overflow: 'hidden',
                  border: '1px solid rgba(255,255,255,0.08)',
                  background: '#0f0f0f',
                  padding: 0,
                  cursor: 'pointer',
                  position: 'relative',
                  transition: 'border-color 0.2s',
                }}
                title={`${p.title || ''} · ${p.filmSite || ''}`}
              >
                <FastImg
                  src={p.thumbnailUrl || p.imageUrl}
                  fallbackSrc={p.imageUrl}
                  alt={p.title || '관광 사진'}
                  draggable={false}
                  onContextMenu={(e) => e.preventDefault()}
                  onDragStart={(e) => e.preventDefault()}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                    display: 'block',
                    userSelect: 'none',
                    WebkitUserDrag: 'none',
                    pointerEvents: 'none',
                  }}
                  onError={(e) => {
                    e.target.style.display = 'none';
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    bottom: 0,
                    left: 0,
                    right: 0,
                    padding: '8px 10px',
                    background: 'linear-gradient(to top, rgba(0,0,0,0.9), transparent)',
                    textAlign: 'left',
                  }}
                >
                  <p
                    style={{
                      margin: 0,
                      fontSize: 12,
                      fontWeight: 600,
                      color: '#fff',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {p.title || '무제'}
                  </p>
                </div>
              </motion.button>
            ))}
      </div>

      <AnimatePresence>
        {activePhoto && isScreen && (
          <motion.div
            key="fullscreen"
            className="pgs-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={(e) => {
              e.stopPropagation();
              setActivePhoto(null);
            }}
          >
            <img
              src={activePhoto.imageUrl || activePhoto.thumbnailUrl}
              alt={activePhoto.title || '관광 사진'}
              draggable={false}
              decoding="async"
              referrerPolicy="no-referrer"
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
              onDragStart={(e) => e.preventDefault()}
            />
            <button
              type="button"
              className={`pgs-full-more${fullInfo ? ' is-on' : ''}`}
              aria-label={fullInfo ? '설명 닫기' : '설명'}
              aria-pressed={fullInfo}
              onClick={(e) => {
                e.stopPropagation();
                setFullInfo((open) => !open);
              }}
            >
              <MoreHorizontal size={20} />
            </button>
            <button
              type="button"
              className="pgs-full-close"
              aria-label="닫기"
              onClick={(e) => {
                e.stopPropagation();
                setActivePhoto(null);
              }}
            >
              <X size={20} />
            </button>
            <AnimatePresence>
              {fullInfo && (
                <motion.div
                  key="full-info"
                  className="pgs-screen-info"
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 18 }}
                  transition={{ duration: 0.2, ease: 'easeOut' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="pgs-screen-caption">
                    <PhotoInfo photo={activePhoto} />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
        {activePhoto && !isScreen && (
          <motion.div
            key="lightbox"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={(e) => {
              // 부모 모달(TravelCourseModal) 의 오버레이로 클릭이 전파되어
              // 두 모달이 동시에 닫히는 것을 차단한다.
              e.stopPropagation();
              setActivePhoto(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(0,0,0,0.92)',
              zIndex: 2000,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24,
              cursor: 'zoom-out',
            }}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              transition={{ duration: 0.25 }}
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: 960,
                width: '100%',
                maxHeight: '90vh',
                background: '#0a0a0a',
                // 모달 상단(좌·우)만 라운드 — 바텀시트 느낌으로 사진이 무대처럼 떠오르게.
                borderTopLeftRadius: 20,
                borderTopRightRadius: 20,
                borderBottomLeftRadius: 0,
                borderBottomRightRadius: 0,
                overflow: 'hidden',
                border: '1px solid rgba(255,255,255,0.08)',
                cursor: 'default',
                display: 'flex',
                flexDirection: 'column',
                position: 'relative',
              }}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActivePhoto(null);
                }}
                aria-label="닫기"
                style={{
                  position: 'absolute',
                  // 이미지 영역과 겹침 완화: 상단·코너에 더 붙임 (safe area 유지, 인셋 없을 때 최소 2px)
                  top: 'max(2px, env(safe-area-inset-top, 0px))',
                  right: 12,
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  background: 'rgba(10,10,15,0.92)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: '#fff',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  zIndex: 20,
                  backdropFilter: 'blur(10px)',
                  WebkitBackdropFilter: 'blur(10px)',
                  boxShadow: '0 6px 18px rgba(0,0,0,0.6)',
                }}
              >
                <X size={20} />
              </button>
              {/* 줌/팬 영역 — 모바일 핀치, 데스크톱 휠/드래그, 더블탭 리셋.
                  이 컨테이너 안에서만 transform 이 적용되므로 아래 설명 텍스트는
                  배율과 무관하게 원본 크기를 유지한다. */}
              <div
                onWheel={handleWheel}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onTouchCancel={handleTouchEnd}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                onClick={handleImageAreaClick}
                onContextMenu={(e) => e.preventDefault()}
                style={{
                  width: '100%',
                  height: '70vh',
                  overflow: 'hidden',
                  background: '#000',
                  touchAction: 'none',
                  cursor: zoom > 1 ? (dragRef.current ? 'grabbing' : 'grab') : 'zoom-in',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  userSelect: 'none',
                  WebkitUserSelect: 'none',
                  position: 'relative',
                }}
              >
                <img
                  src={activePhoto.imageUrl || activePhoto.thumbnailUrl}
                  alt={activePhoto.title || '관광 사진'}
                  draggable={false}
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onDragStart={(e) => e.preventDefault()}
                  style={{
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: 'center center',
                    transition: isInteractingRef.current
                      ? 'none'
                      : 'transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
                    pointerEvents: 'none',
                    willChange: 'transform',
                  }}
                />
              </div>
              <div style={{ padding: 20 }}>
                <h4 style={{ fontSize: 20, fontWeight: 700, color: '#fff', margin: '0 0 8px' }}>
                  {activePhoto.title || '무제'}
                </h4>
                {activePhoto.filmSite && (
                  <p
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 14,
                      fontWeight: 600,
                      color: '#e8e8ed',
                      margin: '0 0 10px',
                    }}
                  >
                    <MapPin size={15} style={{ color: '#c4b5fd', flexShrink: 0 }} />
                    {activePhoto.filmSite}
                  </p>
                )}
                <p
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: '#cbd5e1',
                    margin: '0 0 12px',
                    lineHeight: 1.55,
                  }}
                >
                  {activePhoto.photographer && <span>작가: {activePhoto.photographer} · </span>}
                  {activePhoto.award && <span>{activePhoto.award}</span>}
                  {activePhoto.filmDay && <span> · 촬영 {formatFilmDay(activePhoto.filmDay)}</span>}
                </p>
                {activePhoto.keywords && (
                  <p
                    style={{
                      fontSize: 12,
                      color: '#b8c0cc',
                      margin: 0,
                      lineHeight: 1.6,
                    }}
                  >
                    {activePhoto.keywords}
                  </p>
                )}
                <p
                  style={{
                    fontSize: 11,
                    color: '#94a3b8',
                    marginTop: 12,
                    lineHeight: 1.45,
                  }}
                >
                  © 한국관광공사 포토코리아 관광공모전
                </p>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

function PhotoInfo({ photo, className }) {
  return (
    <div className={className}>
      <h4 style={{ fontSize: 18, fontWeight: 700, color: '#fff', margin: '0 0 8px' }}>
        {photo.title || '무제'}
      </h4>
      {photo.filmSite && (
        <p style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 600, color: '#e8e8ed', margin: '0 0 10px' }}>
          <MapPin size={15} style={{ color: '#c4b5fd', flexShrink: 0 }} />
          {photo.filmSite}
        </p>
      )}
      <p style={{ fontSize: 13, fontWeight: 500, color: '#cbd5e1', margin: '0 0 12px', lineHeight: 1.55 }}>
        {photo.photographer && <span>작가: {photo.photographer} · </span>}
        {photo.award && <span>{photo.award}</span>}
        {photo.filmDay && <span> · 촬영 {formatFilmDay(photo.filmDay)}</span>}
      </p>
      {photo.keywords && (
        <p style={{ fontSize: 12, color: '#b8c0cc', margin: 0, lineHeight: 1.6 }}>{photo.keywords}</p>
      )}
      <p style={{ fontSize: 11, color: '#94a3b8', marginTop: 12, lineHeight: 1.45 }}>
        © 한국관광공사 포토코리아 관광공모전
      </p>
    </div>
  );
}

function formatFilmDay(filmDay) {
  if (!filmDay) return '';
  if (filmDay.length === 6) return `${filmDay.slice(0, 4)}.${filmDay.slice(4, 6)}`;
  if (filmDay.length === 8)
    return `${filmDay.slice(0, 4)}.${filmDay.slice(4, 6)}.${filmDay.slice(6, 8)}`;
  return filmDay;
}
