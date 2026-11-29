"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import axios from "@/src/axiosConfig";
import { useTranslation } from "react-i18next";
import Link from "next/link";
import { X, ChevronLeft, ChevronRight, Headphones, Play, Pause, Camera, ZoomIn, ZoomOut, Maximize2, Navigation } from "lucide-react";
import useBackButtonClose from "@/lib/useBackButtonClose";
import { attachAudioMediaSession } from "@/lib/audioMediaSession";
import {
  getAudioGuideOdiiLang,
  defaultOdiiLangFromUiLang,
  subscribeAudioGuideOdiiLang,
} from "@/lib/audioGuideOdiiLang";
import { resolveGallerySoundMatchKeyword } from "@/lib/photoGalleryRegionalAudio";
import {
  getGalleryOdiiMatch,
  ensureGalleryOdiiMatch,
  prefetchGalleryOdiiBatch,
  invalidateGalleryOdiiCache,
  galleryOdiiItemKey,
} from "@/lib/galleryOdiiMatch";
import RegionWeatherGlyph from "@/components/RegionWeatherGlyph";
import FastImg from "@/components/FastImg";
import { fullImageUrl } from "@/lib/fastImage";

/**
 * 관광사진갤러리 섹션 (공용 컴포넌트).
 *
 * <p>백엔드: GET /api/v1/tour-gallery?q=<keyword>&limit=<n>
 *  - limit ≤ 0 이면 키워드/전체 캐시에서 잘라 내지 않고 가능한 만큼 전부 반환(서비스·어댑터 상한 내).
 *  - 키워드 첫 요청 시 백엔드가 1페이지만 즉시 돌리고 나머지는 백그라운드 적재할 수 있어,
 *    이 컴포넌트는 성공 직후 몇 차례 재조회해 건수가 늘면 목록을 합친다.
 *  - /cine-trip 지역 상세: keyword = 지역명
 *  - DVD 매장 상세: keyword = 시·도명
 *  - 영화 상세 등: keyword = 촬영지/지역명
 *
 * <p>선택: soundLayerEnabled + 검색 키워드가 있으면 Odii(/api/v1/audio-guide/search) 후보 중
 * 지역 문자열 해시로 시작점을 정하고, 사진 카드 인덱스만큼 순환해 트랙을 고른다.
 *
 * <p>정책:
 *  - 응답이 빈 배열이면 섹션 자체를 렌더링하지 않아 UX 공백을 없앰
 *  - 라이트박스: ESC 닫기 / ← → 이동 / 카드 클릭 열기
 *  - 반응형 그리드: 2(모바일) / 3(태블릿) / 4(데스크톱) 열
 *  - layout="rail": 한 줄 가로 스크롤(스와이프) — pet-travel 등 긴 페이지에서 세로 길이 절약
 *  - 스타일은 self-contained (외부 CSS 파일 오염 최소화)
 */
export default function TourGallerySection({
  keyword,
  title,
  subtitle,
  limit = 0,
  apiBase = "/api/v1/tour-gallery",
  accent = "#e50914", // netplix 레드 포인트
  /** "grid" | "rail" — rail 은 가로 스와이프 한 줄 레일 */
  layout = "grid",
  // keyword 가 비어 있어도 API 를 호출해 전체 갤러리 최신순을 노출.
  // 기본 false: 기존 접목 지점(영화·지역·매장)에서는 keyword 가 비면 섹션 자체를 숨김.
  allowEmpty = false,
  // 무한 스크롤 모드. 초기 pageSize 만 그리고, pageSize 씩 증가.
  // 그리드: 문서 세로 스크롤로 하단 센티넬이 보일 때. rail: 가로 레일 끝 스크롤에 반응.
  // 기본 true: limit=0 전량 DOM 렌더·원본 JPEG 폭주를 막기 위해 모든 접점에서 켠다.
  infinite = true,
  pageSize = 24,
  /** 사진 클릭 시 관광공사 오디오 가이드(Odii)와 연동 */
  soundLayerEnabled = false,
  /** Odii 검색어. 미입력 시 keyword 와 동일하게 사용 */
  soundSearchKeyword,
  /** 광역 코드(1~39 등) — 카드 썸네일 우상단 동일 지역 날씨 표시 */
  weatherRegionCode = null,
  /** true 면 촬영지의 동·구로 묶어 한 묶음만 보여 준다. */
  groupByDong = false,
}) {
  const { t, i18n } = useTranslation();
  const isRail = layout === "rail";
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);
  const [errored, setErrored] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(null);
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const [placeKey, setPlaceKey] = useState(null);
  const placeTouched = useRef(false);
  const sentinelRef = useRef(null);
  /** layout="rail" + infinite 일 때 가로 스크롤 컨테이너 (끝 도달 시 더 그리기) */
  const railRef = useRef(null);

  const placeGroups = useMemo(
    () => (groupByDong ? buildPlaceGroups(items) : null),
    [groupByDong, items]
  );

  useEffect(() => {
    placeTouched.current = false;
  }, [keyword]);

  useEffect(() => {
    if (!placeGroups?.length) return undefined;
    setPlaceKey((cur) => {
      if (placeTouched.current && cur && placeGroups.some((g) => g.key === cur)) return cur;
      return placeGroups[0].key;
    });
    return undefined;
  }, [placeGroups]);

  useEffect(() => {
    if (!groupByDong) return undefined;
    setVisibleCount(pageSize);
    setSelectedIndex(null);
    return undefined;
  }, [groupByDong, placeKey, pageSize]);

  const viewItems = useMemo(() => {
    if (!placeGroups || !placeKey) return items;
    return placeGroups.find((g) => g.key === placeKey)?.items ?? items;
  }, [placeGroups, placeKey, items]);

  const [odiiLangRev, setOdiiLangRev] = useState(0);
  useEffect(() => subscribeAudioGuideOdiiLang(() => setOdiiLangRev((n) => n + 1)), []);

  const lang = getAudioGuideOdiiLang(defaultOdiiLangFromUiLang(i18n?.language));
  const effectiveSoundKeyword = useMemo(() => {
    const raw =
      soundSearchKeyword !== undefined && soundSearchKeyword !== null
        ? soundSearchKeyword
        : keyword;
    return String(raw || "").trim();
  }, [soundSearchKeyword, keyword]);

  const selectedGalleryItem = useMemo(() => {
    if (selectedIndex == null || !items[selectedIndex]) return null;
    return items[selectedIndex];
  }, [selectedIndex, items]);

  /** 갤러리 목록이 백그라운드로 늘어나도 동일 사진이면 오디오 effect 재실행 방지 */
  const selectedItemKey = useMemo(() => {
    if (!selectedGalleryItem) return null;
    return galleryOdiiItemKey(selectedGalleryItem);
  }, [selectedGalleryItem]);

  const matchKeywordForOdii = useMemo(
    () =>
      resolveGallerySoundMatchKeyword(
        selectedGalleryItem,
        effectiveSoundKeyword
      ),
    [selectedGalleryItem, effectiveSoundKeyword]
  );

  /** 목록 선조회 캐시 갱신 시 카드 🎧 배지·라이트박스 재렌더 */
  const [odiiMatchRev, setOdiiMatchRev] = useState(0);
  const bumpOdiiMatch = useCallback(() => setOdiiMatchRev((n) => n + 1), []);

  const [lightboxAudioLoading, setLightboxAudioLoading] = useState(false);
  const galleryAudioRef = useRef(null);
  const galleryMediaSessionDetachRef = useRef(null);
  /** 재매칭 캐시 갱신 시 동일 트랙이면 prepare/stop 생략 (재생 끊김 방지) */
  const loadedGalleryAudioRef = useRef({ itemKey: null, audioUrl: null });
  const [playingCue, setPlayingCue] = useState(null);
  /** 오디오 play/pause 시 라이트박스 컨트롤 리렌더 */
  const [galleryAudioUiRev, setGalleryAudioUiRev] = useState(0);

  const stopGalleryAudio = useCallback(() => {
    if (galleryMediaSessionDetachRef.current) {
      try {
        galleryMediaSessionDetachRef.current();
      } catch {
        /* noop */
      }
      galleryMediaSessionDetachRef.current = null;
    }
    if (galleryAudioRef.current) {
      try {
        galleryAudioRef.current.pause();
      } catch {
        /* noop */
      }
      try {
        galleryAudioRef.current.src = "";
      } catch {
        /* noop */
      }
      galleryAudioRef.current = null;
    }
    loadedGalleryAudioRef.current = { itemKey: null, audioUrl: null };
  }, []);

  const isSameLoadedGalleryTrack = useCallback((itemKey, track) => {
    if (!itemKey || !track?.audioUrl) return false;
    const a = galleryAudioRef.current;
    if (!a) return false;
    const loaded = loadedGalleryAudioRef.current;
    return loaded.itemKey === itemKey && loaded.audioUrl === track.audioUrl;
  }, []);

  useEffect(() => {
    if (!soundLayerEnabled) {
      invalidateGalleryOdiiCache();
      return;
    }
    invalidateGalleryOdiiCache(lang);
  }, [soundLayerEnabled, effectiveSoundKeyword, lang, odiiLangRev]);

  useEffect(() => {
    if (!soundLayerEnabled || loading || !items.length) return undefined;
    const controller = new AbortController();
    // 이미지 대역폭을 먼저 쓰고, 오디오 매칭은 idle 이후 소수만 조회.
    const slice = viewItems.slice(0, Math.min(visibleCount, 12));
    const run = () => {
      prefetchGalleryOdiiBatch(slice, effectiveSoundKeyword, lang, {
        photoIndexOffset: 0,
        concurrency: 2,
        signal: controller.signal,
        onUpdate: bumpOdiiMatch,
      });
    };
    let idleId;
    let timeoutId;
    if (typeof requestIdleCallback === "function") {
      idleId = requestIdleCallback(run, { timeout: 2500 });
    } else {
      timeoutId = setTimeout(run, 800);
    }
    return () => {
      controller.abort();
      if (idleId != null && typeof cancelIdleCallback === "function") {
        cancelIdleCallback(idleId);
      }
      if (timeoutId != null) clearTimeout(timeoutId);
    };
  }, [
    soundLayerEnabled,
    loading,
    viewItems,
    visibleCount,
    effectiveSoundKeyword,
    lang,
    odiiLangRev,
    bumpOdiiMatch,
  ]);

  useEffect(() => () => stopGalleryAudio(), [stopGalleryAudio]);

  const prepareAudioElement = useCallback(
    (track, regionKey, itemKey) => {
      if (isSameLoadedGalleryTrack(itemKey, track)) {
        setGalleryAudioUiRev((n) => n + 1);
        return;
      }
      stopGalleryAudio();
      loadedGalleryAudioRef.current = {
        itemKey: itemKey ?? null,
        audioUrl: track?.audioUrl ?? null,
      };
      setPlayingCue({
        kind: "ready",
        regionKey,
        track,
        playbackEnded: false,
      });

      try {
        const audio = new Audio(track.audioUrl);
        audio.preload = "auto";

        const bumpUi = () => setGalleryAudioUiRev((n) => n + 1);
        audio.addEventListener("play", bumpUi);
        audio.addEventListener("pause", bumpUi);

        audio.addEventListener("ended", () => {
          if (galleryAudioRef.current === audio) {
            bumpUi();
            if (galleryMediaSessionDetachRef.current) {
              try {
                galleryMediaSessionDetachRef.current();
              } catch {
                /* noop */
              }
              galleryMediaSessionDetachRef.current = null;
            }
            galleryAudioRef.current = null;
            setPlayingCue((prev) =>
              prev?.kind === "ready" ? { ...prev, playbackEnded: true } : prev
            );
          }
        });
        audio.addEventListener("error", () => {
          if (galleryAudioRef.current === audio) {
            bumpUi();
            if (galleryMediaSessionDetachRef.current) {
              try {
                galleryMediaSessionDetachRef.current();
              } catch {
                /* noop */
              }
              galleryMediaSessionDetachRef.current = null;
            }
            galleryAudioRef.current = null;
            setPlayingCue({
              kind: "error",
              regionKey,
            });
          }
        });
        galleryAudioRef.current = audio;
        galleryMediaSessionDetachRef.current = attachAudioMediaSession(audio, {
          title: track.audioTitle || track.title,
          artworkUrl: track.imageUrl,
        });
        bumpUi();
      } catch {
        setPlayingCue({
          kind: "error",
          regionKey,
        });
      }
    },
    [stopGalleryAudio, isSameLoadedGalleryTrack]
  );

  useEffect(() => {
    if (!soundLayerEnabled) {
      stopGalleryAudio();
      setPlayingCue(null);
      setLightboxAudioLoading(false);
      return undefined;
    }
    const item =
      selectedIndex != null && items[selectedIndex]
        ? items[selectedIndex]
        : null;
    if (selectedIndex === null || !selectedItemKey || !item) {
      stopGalleryAudio();
      setPlayingCue(null);
      setLightboxAudioLoading(false);
      return undefined;
    }

    let cancelled = false;
    const itemKey = selectedItemKey;

    const applyMatch = (match) => {
      if (cancelled || !match) return;
      if (match.status === "ready" && match.track) {
        prepareAudioElement(match.track, match.matchKeyword, itemKey);
        return;
      }
      loadedGalleryAudioRef.current = { itemKey: null, audioUrl: null };
      stopGalleryAudio();
      if (match.status === "noQueries") {
        setPlayingCue({ kind: "noQueries" });
      } else if (match.status === "error") {
        setPlayingCue({ kind: "error", regionKey: match.matchKeyword });
      } else {
        setPlayingCue({ kind: "empty", regionKey: match.matchKeyword });
      }
    };

    const syncFromCache = () => {
      if (cancelled) return;
      const fresh = getGalleryOdiiMatch(lang, item, effectiveSoundKeyword);
      if (!fresh || fresh.status === "pending") return;
      setLightboxAudioLoading(false);
      applyMatch(fresh);
    };

    const cached = getGalleryOdiiMatch(lang, item, effectiveSoundKeyword);
    if (cached && cached.status !== "pending") {
      setLightboxAudioLoading(false);
      applyMatch(cached);
      return () => {
        cancelled = true;
      };
    }

    setLightboxAudioLoading(true);
    const alreadyPreparedForItem =
      loadedGalleryAudioRef.current.itemKey === itemKey &&
      galleryAudioRef.current;
    if (!alreadyPreparedForItem) {
      setPlayingCue(null);
      stopGalleryAudio();
    }

    ensureGalleryOdiiMatch(
      lang,
      item,
      effectiveSoundKeyword,
      selectedIndex,
      {
        onUpdate: () => {
          bumpOdiiMatch();
          syncFromCache();
        },
      }
    ).then((match) => {
      if (cancelled) return;
      setLightboxAudioLoading(false);
      applyMatch(match);
    });

    return () => {
      cancelled = true;
    };
    // items는 의도적으로 제외 — 백그라운드 heal 시 동일 사진 재생이 끊기지 않도록
  }, [
    soundLayerEnabled,
    selectedIndex,
    selectedItemKey,
    effectiveSoundKeyword,
    lang,
    prepareAudioElement,
    stopGalleryAudio,
    bumpOdiiMatch,
  ]);

  const toggleGalleryPlayback = useCallback(() => {
    const a = galleryAudioRef.current;
    if (!a) return;
    if (a.paused) {
      void a.play().catch(() => {
        setPlayingCue((prev) =>
          prev?.track
            ? { kind: "error", regionKey: prev.regionKey }
            : prev
        );
      });
    } else {
      a.pause();
    }
  }, []);
  useEffect(() => {
    let cancelled = false;
    const healTimers = [];

    async function run() {
      const hasKeyword = !!(keyword && keyword.trim());
      if (!hasKeyword && !allowEmpty) {
        setItems([]);
        setLoading(false);
        return;
      }
      try {
        if (reloadTick === 0) setLoading(true);
        setErrored(false);
        const baseParams = hasKeyword ? { q: keyword } : {};
        const wantAll = limit === 0;
        // 2단계 로딩: 전체(limit=0) + 무한스크롤이면 우선 pageSize 만큼만 빠르게 받아
        // 즉시 렌더(스켈레톤 제거)하고, 나머지 전체는 백그라운드로 받아 교체한다.
        const firstLimit = wantAll && infinite ? pageSize : limit;
        const res = await axios.get(apiBase, { params: { ...baseParams, limit: firstLimit } });
        if (cancelled) return;
        const data = res?.data?.data ?? res?.data ?? [];
        const arr = Array.isArray(data) ? data : [];
        setItems(arr);
        setVisibleCount(infinite ? Math.min(pageSize, arr.length) : arr.length);
        setLoading(false);
        const quotaEmpty = arr.length === 0 && (
          res?.data?.code === "UPSTREAM_QUOTA" || (!hasKeyword && allowEmpty)
        );
        if (quotaEmpty) {
          healTimers.push(setTimeout(() => {
            if (!cancelled) setReloadTick((n) => n + 1);
          }, 45000));
        }

        // Phase 2: 전체 목록을 백그라운드로 받아 교체(스켈레톤 없이) → 무한스크롤용.
        if (wantAll && firstLimit !== 0 && !cancelled) {
          (async () => {
            try {
              const resFull = await axios.get(apiBase, { params: { ...baseParams, limit: 0 } });
              if (cancelled) return;
              const dFull = resFull?.data?.data ?? resFull?.data ?? [];
              const arrFull = Array.isArray(dFull) ? dFull : [];
              if (arrFull.length > 0) {
                setItems((prev) => (arrFull.length > prev.length ? arrFull : prev));
              }
            } catch {
              /* 전체 로드 실패 시 Phase 1 결과 유지 */
            }
          })();
        }

        // VisitKoreaGalleryHttpClient: 키워드 캐시 미스 시 1페이지만 동기 반환 후 백그라운드로 전체 적재.
        // limit=0 이라도 첫 응답 건수가 적을 수 있어, 잠시 후 재조회해 늘어난 캐시를 반영한다.
        if (hasKeyword && !cancelled) {
          const healParams = { q: keyword.trim(), limit };
          for (const delayMs of [2500, 8000, 16000]) {
            healTimers.push(
              setTimeout(async () => {
                if (cancelled) return;
                try {
                  const res2 = await axios.get(apiBase, { params: healParams });
                  if (cancelled) return;
                  const d2 = res2?.data?.data ?? res2?.data ?? [];
                  const arr2 = Array.isArray(d2) ? d2 : [];
                  if (arr2.length === 0) return;
                  setItems((prev) => (arr2.length > prev.length ? arr2 : prev));
                  setVisibleCount((vc) => Math.min(vc, arr2.length));
                } catch {
                  /* noop */
                }
              }, delayMs)
            );
          }
        }
      } catch (e) {
        if (!cancelled) {
          setErrored(true);
          setItems([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
      for (const t of healTimers) clearTimeout(t);
    };
  }, [keyword, limit, apiBase, allowEmpty, infinite, pageSize, reloadTick]);

  // 무한 스크롤(그리드): 하단 센티넬이 문서 뷰포트에 들어오면 visibleCount 증가.
  useEffect(() => {
    if (!infinite || isRail) return undefined;
    if (typeof window === "undefined") return undefined;
    if (!sentinelRef.current) return undefined;
    if (visibleCount >= viewItems.length) return undefined;
    const el = sentinelRef.current;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            setVisibleCount((c) => Math.min(c + pageSize, viewItems.length));
          }
        }
      },
      { rootMargin: "600px 0px 600px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [infinite, isRail, pageSize, viewItems.length, visibleCount]);

  // 무한 스크롤(rail): 가로로 끝까지 밀면 남은 카드 chunk 로드 (세로 스크롤 없이도 동작).
  useEffect(() => {
    if (!infinite || !isRail || loading) return undefined;
    const el = railRef.current;
    if (!el) return undefined;
    const thresholdPx = 72;
    let raf = 0;
    const onScroll = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        setVisibleCount((c) => {
          if (c >= viewItems.length) return c;
          if (
            el.scrollLeft + el.clientWidth >=
            el.scrollWidth - thresholdPx
          ) {
            return Math.min(c + pageSize, viewItems.length);
          }
          return c;
        });
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [infinite, isRail, loading, pageSize, viewItems.length]);

  const handleClose = useCallback(() => setSelectedIndex(null), []);

  // 라이트박스가 열린 상태에서 브라우저/모바일 "뒤로 가기" 가
  // 페이지 이동이 아니라 라이트박스 닫기로 동작하도록 history 항목을 관리.
  useBackButtonClose(selectedIndex !== null, handleClose);

  const prefetchOdiiForIndex = useCallback(
    (idx) => {
      if (!soundLayerEnabled || idx == null || idx < 0 || !viewItems[idx]) return;
      ensureGalleryOdiiMatch(lang, viewItems[idx], effectiveSoundKeyword, idx, {
        onUpdate: bumpOdiiMatch,
      });
    },
    [soundLayerEnabled, viewItems, lang, effectiveSoundKeyword, bumpOdiiMatch]
  );

  const handlePrev = useCallback(() => {
    setSelectedIndex((p) => {
      if (p == null || p <= 0) return p;
      const next = p - 1;
      prefetchOdiiForIndex(next);
      prefetchOdiiForIndex(next - 1);
      return next;
    });
  }, [prefetchOdiiForIndex]);

  const handleNext = useCallback(() => {
    setSelectedIndex((p) => {
      if (p == null || p >= viewItems.length - 1) return p;
      const next = p + 1;
      prefetchOdiiForIndex(next);
      prefetchOdiiForIndex(next + 1);
      return next;
    });
  }, [viewItems.length, prefetchOdiiForIndex]);

  useEffect(() => {
    if (selectedIndex === null) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") handleClose();
      else if (e.key === "ArrowLeft") handlePrev();
      else if (e.key === "ArrowRight") handleNext();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedIndex, handleClose, handlePrev, handleNext]);

  const lightboxOpen = selectedIndex !== null;
  useEffect(() => {
    if (!lightboxOpen) return undefined;
    const html = document.documentElement;
    const body = document.body;
    const scrollY = window.scrollY;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    const prevBodyPosition = body.style.position;
    const prevBodyTop = body.style.top;
    const prevBodyWidth = body.style.width;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.width = "100%";

    const blockWheel = (e) => {
      e.preventDefault();
    };
    const blockMiddle = (e) => {
      if (e.button === 1) e.preventDefault();
    };
    window.addEventListener("wheel", blockWheel, { capture: true, passive: false });
    window.addEventListener("mousedown", blockMiddle, true);
    window.addEventListener("auxclick", blockMiddle, true);
    return () => {
      window.removeEventListener("wheel", blockWheel, { capture: true });
      window.removeEventListener("mousedown", blockMiddle, true);
      window.removeEventListener("auxclick", blockMiddle, true);
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      body.style.position = prevBodyPosition;
      body.style.top = prevBodyTop;
      body.style.width = prevBodyWidth;
      window.scrollTo(0, scrollY);
    };
  }, [lightboxOpen]);

  const totalLabel = useMemo(() => {
    if (loading) return null;
    return t("tourGallery.totalCount", { count: viewItems.length });
  }, [viewItems.length, loading, t]);

  // 데이터가 없고 로딩/에러도 끝났다면 섹션 전체 숨김
  if (!loading && !errored && items.length === 0) return null;
  // keyword 가 없는 경우: allowEmpty 모드가 아니면 숨김 (기존 접목 지점 호환 유지)
  if ((!keyword || !keyword.trim()) && !allowEmpty) return null;

  return (
    <section className="tg-section" aria-label={title || t("tourGallery.defaultTitle")}>
      <style>{cssBlock}</style>
      <div className="tg-header">
        <h2 className="tg-title">
          {title || t("tourGallery.defaultTitle")}
          {totalLabel && (
            <span className="tg-total" style={{ color: accent }}>
              ({totalLabel})
            </span>
          )}
        </h2>
        {subtitle && <p className="tg-sub">{subtitle}</p>}
        {placeGroups && placeGroups.length > 0 && (
          <div className="tg-places" role="tablist" aria-label="동·구">
            {placeGroups.map((g) => {
              const on = g.key === placeKey;
              return (
                <button
                  key={g.key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className={`tg-place${on ? " is-on" : ""}`}
                  style={on ? { background: accent, borderColor: accent, color: "#fff" } : undefined}
                  onClick={() => {
                    placeTouched.current = true;
                    setPlaceKey(g.key);
                  }}
                >
                  {g.key}
                  <span className="tg-place-count">{g.items.length}</span>
                </button>
              );
            })}
          </div>
        )}
        {soundLayerEnabled && (
          <p className="tg-sound-hint">
            <Headphones size={14} aria-hidden className="tg-sound-hint-ic" />
            <span>{t("photoGalleryPage.gallerySoundHintPrefetch")}</span>
          </p>
        )}
      </div>

      <div
        ref={isRail ? railRef : undefined}
        className={
          isRail ? "tg-grid tg-grid--rail js-drag-scroll" : "tg-grid"
        }
      >
        {loading
          ? Array.from({ length: isRail ? 6 : 8 }).map((_, i) => (
              <div key={`sk-${i}`} className="tg-card tg-skeleton">
                <div className="tg-img tg-sk-img" />
                <div className="tg-body">
                  <div className="tg-sk-line tg-sk-line-lg" />
                  <div className="tg-sk-line" />
                  <div className="tg-sk-line tg-sk-line-sm" />
                </div>
              </div>
            ))
          : viewItems.slice(0, visibleCount).map((item, index) => {
              void odiiMatchRev;
              const odiiMatch = soundLayerEnabled
                ? getGalleryOdiiMatch(lang, item, effectiveSoundKeyword)
                : null;
              return (
              <button
                type="button"
                key={`${item.galContentId || index}`}
                className="tg-card"
                onClick={() => setSelectedIndex(index)}
                aria-label={`${item.title || ""} ${item.photoLocation || ""}`.trim()}
              >
                <div className="tg-img">
                  {(item.thumbnailUrl || item.imageUrl) && (
                    <FastImg
                      src={item.thumbnailUrl || item.imageUrl}
                      fallbackSrc={item.imageUrl}
                      alt={item.title || ""}
                      priority={index < 8}
                    />
                  )}
                  {soundLayerEnabled && odiiMatch?.status === "ready" && (
                    <span
                      className="tg-audio-pill tg-audio-pill--yes"
                      title={t("photoGalleryPage.galleryAudioBadgeYes")}
                      aria-hidden
                    >
                      <Headphones size={14} />
                    </span>
                  )}
                  {soundLayerEnabled &&
                    (odiiMatch?.status === "none" || odiiMatch?.status === "noQueries") && (
                      <span
                        className="tg-audio-pill tg-audio-pill--no"
                        title={t("photoGalleryPage.galleryAudioBadgeNo")}
                        aria-hidden
                      >
                        <Headphones size={14} />
                      </span>
                    )}
                  {weatherRegionCode && (
                    <span
                      className="tg-weather"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      role="presentation"
                    >
                      <RegionWeatherGlyph regionCode={weatherRegionCode} size={20} variant="default" />
                    </span>
                  )}
                </div>
                <div className="tg-body">
                  <div className="tg-ctitle" title={item.title || ""}>
                    {item.title || t("tourGallery.untitled")}
                  </div>
                  {item.photoLocation && (
                    <div className="tg-meta">📍 {item.photoLocation}</div>
                  )}
                  {(item.photoMonth || item.photographer) && (
                    <div className="tg-meta tg-meta-sub">
                      {item.photoMonth ? `📅 ${formatMonth(item.photoMonth)} ` : ""}
                      {item.photographer ? `· 📷 ${item.photographer}` : ""}
                    </div>
                  )}
                </div>
              </button>
              );
            })}
      </div>

      {infinite && !loading && visibleCount < viewItems.length && !isRail && (
        <div className="tg-more">
          <div ref={sentinelRef} aria-hidden className="tg-sentinel" />
          <button
            type="button"
            className="tg-more-btn"
            onClick={() =>
              setVisibleCount((c) => Math.min(c + pageSize, viewItems.length))
            }
          >
            {t("tourGallery.loadMore", {
              shown: visibleCount,
              total: viewItems.length,
            })}
          </button>
        </div>
      )}
      {infinite && !loading && visibleCount < viewItems.length && isRail && (
        <div className="tg-more tg-more--railHint">
          <button
            type="button"
            className="tg-more-btn"
            onClick={() =>
              setVisibleCount((c) => Math.min(c + pageSize, viewItems.length))
            }
          >
            {t("tourGallery.loadMore", {
              shown: visibleCount,
              total: viewItems.length,
            })}
          </button>
        </div>
      )}

      {selectedIndex !== null && viewItems[selectedIndex] && (
        <GalleryLightboxPortal>
          <Lightbox
            item={viewItems[selectedIndex]}
            index={selectedIndex}
            total={viewItems.length}
            weatherRegionCode={weatherRegionCode}
            hasPrev={selectedIndex > 0}
            hasNext={selectedIndex < viewItems.length - 1}
            onClose={handleClose}
            onPrev={handlePrev}
            onNext={handleNext}
            soundLayerEnabled={soundLayerEnabled}
            audioLoading={lightboxAudioLoading}
            playingCue={playingCue}
            matchKeywordForOdii={matchKeywordForOdii}
            galleryAudioRef={galleryAudioRef}
            galleryAudioUiRev={galleryAudioUiRev}
            onToggleGalleryAudio={toggleGalleryPlayback}
          />
        </GalleryLightboxPortal>
      )}
    </section>
  );
}

function GalleryLightboxPortal({ children }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

function galleryImageSrc(item) {
  return fullImageUrl(item?.imageUrl || item?.thumbnailUrl || "");
}

/** KTO 갤러리 이미지는 http 로 내려오는 경우가 많아 HTTPS 페이지에서 mixed-content 로 막힐 수 있음 */
function normalizeGalleryImageUrl(url) {
  return fullImageUrl(url);
}

/** "현재 날씨"처럼 글자마다 커졌다 진해졌다가 원래로 돌아온다. */
function WeatherPulseLabel({ text }) {
  const chars = Array.from(text || "");
  const count = chars.filter((ch) => !/\s/.test(ch)).length || 1;
  const duration = Math.max(2.2, count * 0.46);
  const step = duration / count;
  let visible = 0;
  return (
    <span className="tg-lb-weather-text">
      {chars.map((ch, i) => {
        if (/\s/.test(ch)) {
          return (
            <span key={i} className="tg-lb-weather-sp">
              {"\u00A0"}
            </span>
          );
        }
        const delay = visible * step;
        visible += 1;
        return (
          <span
            key={i}
            className="tg-lb-weather-ch"
            style={{ animationDelay: `${delay}s`, animationDuration: `${duration}s` }}
          >
            {ch}
          </span>
        );
      })}
    </span>
  );
}

function Lightbox({
  item,
  index = 0,
  total = 0,
  weatherRegionCode = null,
  hasPrev,
  hasNext,
  onClose,
  onPrev,
  onNext,
  soundLayerEnabled,
  audioLoading,
  playingCue,
  matchKeywordForOdii,
  galleryAudioRef,
  galleryAudioUiRev,
  onToggleGalleryAudio,
}) {
  const { t } = useTranslation();
  const [imageBroken, setImageBroken] = useState(false);
  const [imageSrc, setImageSrc] = useState(() => galleryImageSrc(item));

  useEffect(() => {
    setImageBroken(false);
    setImageSrc(galleryImageSrc(item));
  }, [item?.galContentId, item?.imageUrl, item?.thumbnailUrl]);

  // ── 확대/축소(핀치·휠·더블탭) + 패닝 ────────────────────────────────
  const stageRef = useRef(null);
  const [zoom, setZoom] = useState({ scale: 1, tx: 0, ty: 0 });
  const isZoomed = zoom.scale > 1.01;
  const gesture = useRef({
    pointers: new Map(),
    mode: null, // 'pan' | 'pinch' | null
    startDist: 0,
    startScale: 1,
    startTx: 0,
    startTy: 0,
    panStartX: 0,
    panStartY: 0,
    downX: 0,
    downY: 0,
    downTime: 0,
    moved: false,
    lastTapTime: 0,
    movedSinceClose: false,
    lastPointerType: "mouse",
  });

  const resetZoom = useCallback(() => setZoom({ scale: 1, tx: 0, ty: 0 }), []);

  // 사진이 바뀌면(prev/next) 줌 초기화
  useEffect(() => {
    resetZoom();
  }, [item?.galContentId, resetZoom]);

  const clampPan = useCallback((scale, tx, ty) => {
    const el = stageRef.current;
    if (!el) return { tx, ty };
    const r = el.getBoundingClientRect();
    const maxX = (r.width * (scale - 1)) / 2;
    const maxY = (r.height * (scale - 1)) / 2;
    return {
      tx: Math.max(-maxX, Math.min(maxX, tx)),
      ty: Math.max(-maxY, Math.min(maxY, ty)),
    };
  }, []);

  const applyScale = useCallback(
    (nextScaleRaw, keepPan) => {
      const nextScale = Math.min(4, Math.max(1, nextScaleRaw));
      setZoom((prev) => {
        if (nextScale <= 1.01) return { scale: 1, tx: 0, ty: 0 };
        const base = keepPan ? { tx: prev.tx, ty: prev.ty } : { tx: prev.tx, ty: prev.ty };
        const { tx, ty } = clampPan(nextScale, base.tx, base.ty);
        return { scale: nextScale, tx, ty };
      });
    },
    [clampPan]
  );

  const onStagePointerDown = useCallback(
    (e) => {
      const g = gesture.current;
      const stage = stageRef.current;
      try {
        stage?.setPointerCapture?.(e.pointerId);
      } catch {
        /* noop */
      }
      g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      g.downX = e.clientX;
      g.downY = e.clientY;
      g.downTime = Date.now();
      g.moved = false;
      g.lastPointerType = e.pointerType || "mouse";

      if (g.pointers.size === 2) {
        const pts = [...g.pointers.values()];
        const dx = pts[0].x - pts[1].x;
        const dy = pts[0].y - pts[1].y;
        g.mode = "pinch";
        g.startDist = Math.hypot(dx, dy) || 1;
        g.startScale = zoom.scale;
        g.startTx = zoom.tx;
        g.startTy = zoom.ty;
      } else if (zoom.scale > 1.01) {
        g.mode = "pan";
        g.panStartX = e.clientX;
        g.panStartY = e.clientY;
        g.startTx = zoom.tx;
        g.startTy = zoom.ty;
      } else {
        g.mode = null;
      }
    },
    [zoom.scale, zoom.tx, zoom.ty]
  );

  const onStagePointerMove = useCallback(
    (e) => {
      const g = gesture.current;
      if (!g.pointers.has(e.pointerId)) return;
      g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (g.mode === "pinch" && g.pointers.size >= 2) {
        e.preventDefault();
        const pts = [...g.pointers.values()];
        const dx = pts[0].x - pts[1].x;
        const dy = pts[0].y - pts[1].y;
        const dist = Math.hypot(dx, dy) || 1;
        const nextScale = Math.min(4, Math.max(1, (g.startScale * dist) / g.startDist));
        g.moved = true;
        g.movedSinceClose = true;
        setZoom(() => {
          if (nextScale <= 1.01) return { scale: 1, tx: 0, ty: 0 };
          const { tx, ty } = clampPan(nextScale, g.startTx, g.startTy);
          return { scale: nextScale, tx, ty };
        });
      } else if (g.mode === "pan") {
        e.preventDefault();
        const ntx = g.startTx + (e.clientX - g.panStartX);
        const nty = g.startTy + (e.clientY - g.panStartY);
        if (Math.abs(e.clientX - g.panStartX) > 3 || Math.abs(e.clientY - g.panStartY) > 3) {
          g.moved = true;
          g.movedSinceClose = true;
        }
        setZoom((prev) => {
          const { tx, ty } = clampPan(prev.scale, ntx, nty);
          return { ...prev, tx, ty };
        });
      }
    },
    [clampPan]
  );

  const onStagePointerUp = useCallback(
    (e) => {
      const g = gesture.current;
      g.pointers.delete(e.pointerId);
      const wasQuickTap =
        !g.moved && Date.now() - g.downTime < 250 && g.pointers.size === 0;

      if (wasQuickTap) {
        const now = Date.now();
        if (now - g.lastTapTime < 320) {
          // 더블탭 → 줌 토글
          g.lastTapTime = 0;
          applyScale(zoom.scale > 1.01 ? 1 : 2.5, false);
        } else {
          g.lastTapTime = now;
        }
      }

      if (g.pointers.size < 2 && g.mode === "pinch") {
        g.mode = zoom.scale > 1.01 ? "pan" : null;
      }
      if (g.pointers.size === 0) g.mode = null;
    },
    [applyScale, zoom.scale]
  );

  const onStageWheel = useCallback(
    (e) => {
      if (e.ctrlKey || Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        const dir = e.deltaY < 0 ? 1 : -1;
        applyScale(zoom.scale + dir * 0.3, true);
      }
    },
    [applyScale, zoom.scale]
  );

  // 줌 상태에서 닫기 클릭 오작동 방지: 패닝 직후의 클릭은 무시
  const guardClose = useCallback(() => {
    const g = gesture.current;
    if (g.movedSinceClose) {
      g.movedSinceClose = false;
      return;
    }
    onClose();
  }, [onClose]);

  const mapSearchHref = useMemo(() => {
    const q = String(item?.photoLocation || item?.title || "").trim();
    if (!q) return null;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  }, [item?.photoLocation, item?.title]);

  const handleImageError = useCallback(() => {
    const raw = String(item?.imageUrl || item?.thumbnailUrl || "").trim();
    const https = normalizeGalleryImageUrl(raw);
    if (imageSrc === https && raw.startsWith("http://") && https !== raw) {
      setImageSrc(raw);
      return;
    }
    setImageBroken(true);
  }, [imageSrc, item?.imageUrl, item?.thumbnailUrl]);

  const audioGuideHref =
    matchKeywordForOdii && matchKeywordForOdii.trim()
      ? `/audio-guide?q=${encodeURIComponent(matchKeywordForOdii.trim())}`
      : "/audio-guide";

  const cueBlock =
    soundLayerEnabled && (audioLoading || playingCue) ? (
      <div className="tg-lb-audio" data-audio-ui={galleryAudioUiRev}>
        {audioLoading ? (
          <div className="tg-lb-audio-muted tg-lb-audio-loading" role="status" aria-live="polite">
            {t("photoGalleryPage.audioLoading")}
          </div>
        ) : null}
        {!audioLoading && playingCue?.kind === "ready" && playingCue.track && (
          <>
            <div className="tg-lb-audio-badge">
              <Headphones size={14} aria-hidden />
              <span>{t("photoGalleryPage.audioCueHead")}</span>
            </div>
            <div className="tg-lb-audio-primary">
              {t("photoGalleryPage.audioCuePrimary", {
                title:
                  playingCue.track.title ||
                  playingCue.track.audioTitle ||
                  "",
              })}
            </div>
            {playingCue.playbackEnded ? (
              <div className="tg-lb-audio-secondary tg-lb-audio-ended">
                {t("photoGalleryPage.audioEnded")}
              </div>
            ) : (
              <>
                <div className="tg-lb-audio-secondary">
                  {galleryAudioRef.current && !galleryAudioRef.current.paused
                    ? t("photoGalleryPage.audioCueSecondary", {
                        audioTitle:
                          playingCue.track.audioTitle ||
                          playingCue.track.title ||
                          "",
                      })
                    : galleryAudioRef.current?.paused &&
                        galleryAudioRef.current.currentTime > 0
                      ? t("photoGalleryPage.audioPausedLabel", {
                          audioTitle:
                            playingCue.track.audioTitle ||
                            playingCue.track.title ||
                            "",
                        })
                      : t("photoGalleryPage.audioTapToPlay")}
                </div>
                <div className="tg-lb-audio-controls">
                  <button
                    type="button"
                    className="tg-lb-audio-playbtn"
                    onClick={onToggleGalleryAudio}
                    aria-pressed={Boolean(
                      galleryAudioRef.current && !galleryAudioRef.current.paused
                    )}
                    aria-label={
                      galleryAudioRef.current && !galleryAudioRef.current.paused
                        ? t("photoGalleryPage.pauseAudio")
                        : t("photoGalleryPage.playAudio")
                    }
                  >
                    {galleryAudioRef.current && !galleryAudioRef.current.paused ? (
                      <Pause size={18} aria-hidden />
                    ) : (
                      <Play size={18} aria-hidden />
                    )}
                    <span>
                      {galleryAudioRef.current && !galleryAudioRef.current.paused
                        ? t("photoGalleryPage.pauseAudio")
                        : t("photoGalleryPage.playAudio")}
                    </span>
                  </button>
                </div>
              </>
            )}
            <p className="tg-lb-audio-disclaimer">
              {t("photoGalleryPage.audioRegionalDisclaimer")}
            </p>
            <Link href={audioGuideHref} className="tg-lb-audio-link">
              {t("photoGalleryPage.openAudioGuide")}
            </Link>
          </>
        )}
        {!audioLoading && playingCue?.kind === "noQueries" && (
          <div className="tg-lb-audio-muted">{t("photoGalleryPage.audioCuePrefetchNone")}</div>
        )}
        {!audioLoading && playingCue?.kind === "empty" && (
          <div className="tg-lb-audio-muted">{t("photoGalleryPage.audioCuePrefetchNone")}</div>
        )}
        {!audioLoading && playingCue?.kind === "error" && (
          <div className="tg-lb-audio-muted">{t("photoGalleryPage.audioCueError")}</div>
        )}
      </div>
    ) : null;

  const zoomPct = Math.round(zoom.scale * 100);

  return (
    <div
      className="tg-lb-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={item.title || t("tourGallery.lightboxLabel")}
      onClick={guardClose}
    >
      <div className="tg-lb-inner" onClick={(e) => e.stopPropagation()}>
        {/* 상단바: 현재/전체 인덱스 + 위치 칩 */}
        <div className="tg-lb-topbar">
          {total > 0 && (
            <span className="tg-lb-index">
              {(index + 1).toLocaleString()} / {total.toLocaleString()}
            </span>
          )}
          {item.photoLocation && (
            <span className="tg-lb-loc-chip" title={item.photoLocation}>
              📍 {item.photoLocation}
            </span>
          )}
        </div>

        <div
          ref={stageRef}
          className={`tg-lb-stage${isZoomed ? " is-zoomed" : ""}`}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerUp}
          onPointerCancel={onStagePointerUp}
          onWheel={onStageWheel}
          onDoubleClick={(e) => {
            // 터치는 pointerUp 의 더블탭 처리로 이미 토글되므로 중복 방지
            if (gesture.current.lastPointerType === "touch") return;
            e.preventDefault();
            applyScale(zoom.scale > 1.01 ? 1 : 2.5, false);
          }}
        >
          {imageBroken || !imageSrc ? (
            <div className="tg-lb-fallback" role="img" aria-label={item.title || ""}>
              <Camera size={42} strokeWidth={1.5} aria-hidden />
              <p>{t("tourGallery.imageUnavailable")}</p>
            </div>
          ) : (
            <img
              src={imageSrc}
              alt={item.title || ""}
              className="tg-lb-img"
              decoding="async"
              referrerPolicy="no-referrer"
              draggable={false}
              onError={handleImageError}
              style={{
                transform: `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.scale})`,
              }}
            />
          )}

          {/* 확대/축소 컨트롤 */}
          {!imageBroken && imageSrc && (
            <div className="tg-lb-zoomctl" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="tg-lb-zoombtn"
                onClick={() => applyScale(zoom.scale - 0.5, true)}
                disabled={zoom.scale <= 1.01}
                aria-label={t("tourGallery.zoomOut", "축소")}
              >
                <ZoomOut size={18} />
              </button>
              <span className="tg-lb-zoompct">{zoomPct}%</span>
              <button
                type="button"
                className="tg-lb-zoombtn"
                onClick={() => applyScale(zoom.scale + 0.5, true)}
                disabled={zoom.scale >= 4}
                aria-label={t("tourGallery.zoomIn", "확대")}
              >
                <ZoomIn size={18} />
              </button>
              {isZoomed && (
                <button
                  type="button"
                  className="tg-lb-zoombtn"
                  onClick={resetZoom}
                  aria-label={t("tourGallery.zoomReset", "원본")}
                >
                  <Maximize2 size={18} />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="tg-lb-caption">
          <div className="tg-lb-title">{item.title}</div>
          <div className="tg-lb-meta">
            {item.photoMonth ? `📅 ${formatMonth(item.photoMonth)}` : ""}
            {item.photographer ? `${item.photoMonth ? " · " : ""}📷 ${item.photographer}` : ""}
          </div>

          {/* 행동 버튼 + 지역 날씨 */}
          <div className="tg-lb-actions">
            {mapSearchHref && (
              <a
                className="tg-lb-action"
                href={mapSearchHref}
                target="_blank"
                rel="noreferrer noopener"
              >
                <Navigation size={15} aria-hidden />
                <span>{t("tourGallery.findRoute", "길찾기")}</span>
              </a>
            )}
            {(weatherRegionCode || item.photoLocation) && (
              <span className="tg-lb-action tg-lb-action--weather" aria-label={t("tourGallery.localWeather", "현재 날씨")}>
                <RegionWeatherGlyph
                  regionCode={weatherRegionCode}
                  areaName={item.photoLocation}
                  size={30}
                  variant="default"
                  eager
                  animated
                />
                <WeatherPulseLabel text={t("tourGallery.localWeather", "현재 날씨")} />
              </span>
            )}
          </div>

          {cueBlock}
        </div>
        <button
          className="tg-lb-btn tg-lb-close"
          onClick={onClose}
          aria-label={t("tourGallery.close")}
        >
          <X size={22} />
        </button>
        {hasPrev && (
          <button
            className="tg-lb-btn tg-lb-prev"
            onClick={onPrev}
            aria-label={t("tourGallery.prev")}
          >
            <ChevronLeft size={24} />
          </button>
        )}
        {hasNext && (
          <button
            className="tg-lb-btn tg-lb-next"
            onClick={onNext}
            aria-label={t("tourGallery.next")}
          >
            <ChevronRight size={24} />
          </button>
        )}
      </div>
    </div>
  );
}

// yyyyMM → "2024.06" 형태. 원본이 형식이 다르면 그대로 반환.
function formatMonth(ym) {
  if (!ym) return "";
  if (/^\d{6}$/.test(ym)) return `${ym.slice(0, 4)}.${ym.slice(4, 6)}`;
  return ym;
}

const OTHER_PLACE = "그 밖";

function locationTokens(loc) {
  return String(loc || "")
    .split(/[\s,·_/]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const gluedDong = t.match(/^([가-힣]{1,10}동)\d+가$/);
      return gluedDong ? gluedDong[1] : t;
    });
}

/** 촬영지 문자열에 적힌 행정구역만. 제목·상호(막걸리, 닭한마리)는 보지 않는다. */
function placeKeyOf(item) {
  const tokens = locationTokens(item?.photoLocation);
  const dong = [...tokens].reverse().find((t) => /^[가-힣]{1,10}(?:동|읍|면)$/.test(t));
  if (dong) return dong;
  const hasEupMyeon = tokens.some((t) => /(?:읍|면)$/.test(t));
  if (hasEupMyeon) {
    const ri = [...tokens].reverse().find((t) => /^[가-힣]{1,8}리$/.test(t));
    if (ri) return ri;
  }
  const ga = [...tokens].reverse().find((t) => /^(?:[가-힣]{1,8})?\d+가$/.test(t));
  if (ga) return ga;
  const gu = [...tokens].reverse().find((t) => /^[가-힣]{1,6}구$/.test(t) && !t.endsWith("지구"));
  if (gu) return gu;
  return OTHER_PLACE;
}

function buildPlaceGroups(list) {
  const map = new Map();
  for (const item of list) {
    const key = placeKeyOf(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  const groups = [];
  for (const [key, groupItems] of map) {
    groups.push({ key, items: groupItems });
  }
  groups.sort((a, b) => {
    const rank = (key) => {
      if (key === OTHER_PLACE) return 3;
      if (/(?:동|읍|면|리)$/.test(key) || /\d+가$/.test(key)) return 0;
      if (/구$/.test(key)) return 1;
      return 2;
    };
    const d = rank(a.key) - rank(b.key);
    if (d !== 0) return d;
    return b.items.length - a.items.length;
  });
  return groups;
}

const cssBlock = `
.tg-section {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 24px 0 8px;
}
.tg-header {
  max-width: 100%;
  min-width: 0;
  padding: 0 4px 12px;
}
.tg-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 1.15rem;
  font-weight: 700;
  color: inherit;
}
.tg-total {
  font-size: 0.9rem;
  font-weight: 700;
}
.tg-sub {
  margin: 4px 0 0;
  font-size: 0.85rem;
  color: #9aa0a6;
}
.tg-places {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  padding: 12px 0 2px;
}
.tg-place {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  padding: 7px 12px;
  cursor: pointer;
}
.tg-place-count {
  font-size: 12px;
  font-weight: 600;
  opacity: 0.75;
}
.tg-sound-hint {
  margin: 10px 4px 0;
  font-size: 0.82rem;
  color: #67e8f9;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 760px;
  line-height: 1.45;
}
.tg-sound-hint-ic {
  flex-shrink: 0;
  margin-top: 2px;
  opacity: 0.9;
}
.tg-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@media (min-width: 640px) {
  .tg-grid:not(.tg-grid--rail) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (min-width: 1024px) {
  .tg-grid:not(.tg-grid--rail) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
/* 가로 스와이프 레일 (pet-travel 등) — 가로 제스처는 이 박스 안에서만 소비 */
.tg-grid.tg-grid--rail {
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  overflow-x: auto;
  overflow-y: visible;
  gap: 12px;
  scroll-snap-type: x mandatory;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-x pinch-zoom;
  overscroll-behavior-x: contain;
  align-items: stretch;
  grid-template-columns: unset;
  padding-bottom: 4px;
}
.tg-grid.tg-grid--rail .tg-card,
.tg-grid.tg-grid--rail .tg-skeleton {
  flex: 0 0 auto;
  width: min(46vw, 200px);
  max-width: 220px;
  scroll-snap-align: start;
}
.tg-card {
  display: flex;
  flex-direction: column;
  text-align: left;
  background: rgba(20, 20, 20, 0.85);
  border: 1px solid rgba(255,255,255,0.06);
  border-radius: 12px;
  overflow: hidden;
  cursor: pointer;
  color: #f1f1f1;
  padding: 0;
  transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
  content-visibility: auto;
  contain-intrinsic-size: 220px 260px;
}
.tg-card:hover {
  border-color: rgba(255, 255, 255, 0.16);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
}
.tg-card:focus-visible {
  outline: 2px solid #e50914;
  outline-offset: 2px;
}
.tg-img {
  position: relative;
  width: 100%;
  padding-top: 66.67%;
  background: #0e0e0e;
  overflow: hidden;
}
.tg-img img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transform: scale(1);
  transition: transform 0.18s ease-out;
}
@media (hover: hover) and (pointer: fine) {
  .tg-card:hover .tg-img img,
  .tg-card:focus-visible .tg-img img {
    transform: scale(1.18);
  }
}
.tg-weather {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  pointer-events: auto;
}
.tg-audio-pill {
  position: absolute;
  bottom: 8px;
  left: 8px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  pointer-events: none;
}
.tg-audio-pill--yes {
  background: rgba(16, 185, 129, 0.92);
  color: #042f1e;
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.35);
}
.tg-audio-pill--no {
  background: rgba(0, 0, 0, 0.5);
  color: rgba(255, 255, 255, 0.45);
}
.tg-body {
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tg-ctitle {
  font-size: 0.95rem;
  font-weight: 600;
  line-height: 1.3;
  color: #f5f5f5;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.tg-meta {
  font-size: 0.78rem;
  color: #bdbdbd;
}
.tg-meta-sub {
  color: #9a9a9a;
}

.tg-skeleton { cursor: default; }
.tg-sk-img, .tg-sk-line {
  background: linear-gradient(90deg, #2a2a2a 0%, #3a3a3a 50%, #2a2a2a 100%);
  background-size: 200% 100%;
  animation: tg-shine 1.4s linear infinite;
  border-radius: 6px;
}
.tg-sk-img {
  position: absolute;
  inset: 0;
}
.tg-sk-line {
  height: 10px;
  margin-top: 6px;
  width: 70%;
}
.tg-sk-line-lg { height: 14px; width: 85%; }
.tg-sk-line-sm { width: 45%; }
@keyframes tg-shine {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.tg-more {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin: 18px 0 4px;
}
.tg-more--railHint {
  margin: 10px 0 2px;
  gap: 8px;
}
.tg-sentinel { width: 1px; height: 1px; }
.tg-more-btn {
  background: rgba(255, 255, 255, 0.08);
  color: #f1f1f1;
  border: 1px solid rgba(255, 255, 255, 0.16);
  padding: 10px 18px;
  border-radius: 999px;
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.tg-more-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  border-color: rgba(255, 255, 255, 0.28);
}

.tg-lb-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.92);
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overscroll-behavior: none;
  touch-action: none;
}
.tg-lb-inner {
  position: relative;
  max-width: 92vw;
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.tg-lb-stage {
  position: relative;
  max-width: 92vw;
  max-height: 80vh;
  overflow: hidden;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}
.tg-lb-stage.is-zoomed { cursor: grab; }
.tg-lb-stage.is-zoomed:active { cursor: grabbing; }
.tg-lb-img {
  max-width: 92vw;
  max-height: 80vh;
  object-fit: contain;
  border-radius: 8px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.6);
  transform-origin: center center;
  -webkit-user-drag: none;
  user-select: none;
  touch-action: none;
}
.tg-lb-topbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
  margin-bottom: 10px;
  max-width: 92vw;
}
.tg-lb-index {
  font-size: 0.78rem;
  font-weight: 800;
  letter-spacing: 0.02em;
  color: #f5f5f5;
  background: rgba(255, 255, 255, 0.12);
  border: 1px solid rgba(255, 255, 255, 0.18);
  padding: 4px 10px;
  border-radius: 999px;
}
.tg-lb-loc-chip {
  font-size: 0.78rem;
  font-weight: 600;
  color: #e6e6e6;
  background: rgba(0, 0, 0, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.14);
  padding: 4px 10px;
  border-radius: 999px;
  max-width: 60vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tg-lb-zoomctl {
  position: absolute;
  bottom: 10px;
  right: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 999px;
  background: rgba(15, 15, 15, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(2px);
  z-index: 4;
}
.tg-lb-zoombtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  cursor: pointer;
  transition: background 0.15s ease;
}
.tg-lb-zoombtn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.22); }
.tg-lb-zoombtn:disabled { opacity: 0.35; cursor: default; }
.tg-lb-zoompct {
  min-width: 40px;
  text-align: center;
  font-size: 0.74rem;
  font-weight: 700;
  color: #f1f1f1;
}
.tg-lb-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.tg-lb-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 13px;
  border-radius: 999px;
  font-size: 0.82rem;
  font-weight: 700;
  color: #f1f1f1;
  background: rgba(255, 255, 255, 0.09);
  border: 1px solid rgba(255, 255, 255, 0.16);
  text-decoration: none;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.tg-lb-action:hover {
  background: rgba(255, 255, 255, 0.16);
  border-color: rgba(255, 255, 255, 0.3);
}
.tg-lb-action--weather {
  cursor: default;
  color: #ffb020;
  background: rgba(255, 176, 32, 0.14);
  border-color: rgba(255, 196, 64, 0.55);
}
.tg-lb-weather-text {
  display: inline-flex;
  align-items: baseline;
}
.tg-lb-weather-ch {
  display: inline-block;
  transform-origin: 50% 70%;
  font-weight: 500;
  font-synthesis: weight;
  color: #ffb020;
  animation: tg-weather-emph 2.2s ease-in-out infinite;
}
.tg-lb-weather-sp {
  display: inline-block;
  width: 0.35em;
}
@keyframes tg-weather-emph {
  0%, 16%, 100% {
    transform: scale(1);
    font-weight: 500;
    color: #ffb020;
    text-shadow: none;
  }
  7% {
    transform: scale(1.38);
    font-weight: 900;
    color: #ffe08a;
    text-shadow:
      0.7px 0 0 currentColor,
      -0.7px 0 0 currentColor,
      0 0.45px 0 currentColor,
      0 -0.35px 0 currentColor;
  }
}
@media (prefers-reduced-motion: reduce) {
  .tg-lb-weather-ch {
    animation: none;
    font-weight: 800;
    color: #ffc44d;
  }
}
.tg-lb-fallback {
  width: min(92vw, 720px);
  min-height: 240px;
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px 24px;
  border-radius: 12px;
  background: rgba(30, 30, 30, 0.92);
  border: 1px dashed rgba(255, 255, 255, 0.2);
  color: #e5e7eb;
  text-align: center;
}
.tg-lb-fallback p {
  margin: 0;
  font-size: 0.9rem;
  line-height: 1.5;
  color: #d1d5db;
}
.tg-lb-caption {
  margin-top: 10px;
  text-align: center;
  color: #e6e6e6;
  max-width: 92vw;
}
.tg-lb-title {
  font-size: 1rem;
  font-weight: 700;
}
.tg-lb-meta {
  margin-top: 2px;
  font-size: 0.85rem;
  color: #bdbdbd;
}
.tg-lb-audio {
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(34, 211, 238, 0.07);
  border: 1px solid rgba(34, 211, 238, 0.25);
  text-align: left;
}
.tg-lb-audio-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.72rem;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #a5f3fc;
  margin-bottom: 8px;
}
.tg-lb-audio-primary {
  font-size: 0.95rem;
  font-weight: 700;
  color: #f0fdff;
  line-height: 1.35;
}
.tg-lb-audio-secondary {
  margin-top: 6px;
  font-size: 0.82rem;
  color: #c5fcf9;
  line-height: 1.45;
}
.tg-lb-audio-ended {
  color: #fde68a;
}
.tg-lb-audio-controls {
  margin-top: 12px;
}
.tg-lb-audio-playbtn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid rgba(253, 224, 71, 0.45);
  background: rgba(253, 224, 71, 0.12);
  color: #fef9c3;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.tg-lb-audio-playbtn:hover {
  background: rgba(253, 224, 71, 0.22);
  border-color: rgba(253, 224, 71, 0.65);
}
.tg-lb-audio-disclaimer {
  margin: 12px 0 0;
  font-size: 0.74rem;
  line-height: 1.45;
  color: #a8a29e;
}
.tg-lb-audio-link {
  display: inline-block;
  margin-top: 10px;
  font-size: 0.82rem;
  font-weight: 700;
  color: #fde047;
  text-decoration: underline;
}
.tg-lb-audio-link:hover {
  color: #fef08a;
}
.tg-lb-audio-muted {
  font-size: 0.84rem;
  color: #d6d3d1;
  line-height: 1.45;
}
.tg-lb-audio-loading {
  color: rgba(255, 255, 255, 0.88);
  font-weight: 600;
}
.tg-lb-btn {
  position: absolute;
  background: rgba(20, 20, 20, 0.85);
  border: 1px solid rgba(255, 255, 255, 0.15);
  color: #fff;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}
.tg-lb-btn:hover {
  background: rgba(60, 60, 60, 0.95);
  transform: scale(1.05);
}
.tg-lb-close { top: -48px; right: 0; }
.tg-lb-prev  { left: -6px; top: 50%; transform: translateY(-50%); }
.tg-lb-next  { right: -6px; top: 50%; transform: translateY(-50%); }
@media (max-width: 640px) {
  .tg-lb-close { top: 4px; right: 4px; }
  .tg-lb-prev  { left: 4px; }
  .tg-lb-next  { right: 4px; }
}
`;
