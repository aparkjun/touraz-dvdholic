package fast.campus.netplix.visitkorea;

import fast.campus.netplix.client.HttpClient;
import fast.campus.netplix.tour.TourGallery;
import fast.campus.netplix.tour.TourGalleryPort;
import fast.campus.netplix.util.ObjectMapperUtil;
import jakarta.annotation.PostConstruct;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

/**
 * 한국관광공사 관광사진갤러리(PhotoGalleryService1) HTTP 어댑터.
 *
 * <p>전략:
 * - 키워드 없는 전체 목록은 한 번 로딩 후 24h in-memory 캐시.
 * - 키워드 검색은 키워드별 개별 캐시(최대 64개, LRU 근사치).
 * - serviceKey 미설정 또는 Forbidden 시 빈 리스트 반환 → UI 섹션 자연 숨김.
 * - 일일 쿼터 1,000회 고려해 호출 폭주 방지.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class VisitKoreaGalleryHttpClient implements TourGalleryPort {

    private static final int MAX_PAGE_SIZE = 200;
    private static final String ALL_KEY = "__ALL__";
    private static final int MAX_KEYWORD_CACHE = 64;
    // 안전 상한 — 현재 galleryList1 totalCount ≈ 6,100 장. 50 페이지(= 10,000장) 가드로
    // 공급자가 급격히 데이터를 늘려도 쿼터 폭주 방지.
    private static final int MAX_PAGES_ALL = 50;
    // 키워드 검색은 보통 훨씬 적음. 넉넉히 20 페이지(= 4,000장) 가드.
    private static final int MAX_PAGES_KEYWORD = 20;

    private final HttpClient httpClient;

    @Value("${visitkorea.gallery.api-key:}")
    private String serviceKey;

    @Value("${visitkorea.gallery.list-url:https://apis.data.go.kr/B551011/PhotoGalleryService1/galleryList1}")
    private String listUrl;

    @Value("${visitkorea.gallery.search-url:https://apis.data.go.kr/B551011/PhotoGalleryService1/gallerySearchList1}")
    private String searchUrl;

    @Value("${visitkorea.gallery.cache-minutes:1440}")
    private long cacheMinutes;

    private final Map<String, CacheSnapshot> cache = new ConcurrentHashMap<>();
    /** 429 이후 이 시각까지 galleryList/gallerySearch 신규 호출을 하지 않는다. */
    private volatile long quotaBackoffUntilEpochMs = 0L;
    /**
     * UI 키(소문자 정규화) → 실제 KTO gallerySearchList1 에 넘긴 검색어.
     * 짧은 지명(서울)이 0건일 때 정식명(서울특별시)으로 맞춰 페이지네이션을 이어간다.
     */
    private final Map<String, String> galleryKeywordApiForm = new ConcurrentHashMap<>();

    @Override
    public boolean isConfigured() {
        return serviceKey != null && !serviceKey.isBlank()
                && listUrl != null && !listUrl.isBlank();
    }

    @Override
    public boolean isUpstreamQuotaLimited() {
        return System.currentTimeMillis() < quotaBackoffUntilEpochMs;
    }

    private void markQuotaLimited(String reason) {
        long until = System.currentTimeMillis() + TimeUnit.HOURS.toMillis(6);
        if (quotaBackoffUntilEpochMs >= until - TimeUnit.MINUTES.toMillis(1)) return;
        quotaBackoffUntilEpochMs = until;
        log.warn("[GALLERY] API 일일 할당량 초과 — 6시간 동안 신규 호출을 멈춥니다. reason={}", reason);
    }

    private static boolean looksLikeQuota(String message) {
        if (message == null || message.isBlank()) return false;
        return message.contains("429")
                || message.contains("LIMITED_NUMBER_OF_SERVICE_REQUESTS");
    }

    @PostConstruct
    void prewarm() {
        if (!isConfigured()) {
            log.info("[GALLERY] serviceKey/URL 미설정 - 프리워밍 생략");
            return;
        }
        try {
            refreshAll();
            log.info("[GALLERY] 프리워밍 완료 - {} 건 로드", getSnapshot(ALL_KEY).photos.size());
        } catch (Exception ex) {
            log.warn("[GALLERY] 프리워밍 실패 (다음 호출에서 재시도): {}", ex.getMessage());
        }
    }

    @Override
    public List<TourGallery> fetchAll(int limit) {
        if (!isConfigured()) return List.of();
        CacheSnapshot snap = getSnapshot(ALL_KEY);
        if (isStale(snap) && !isUpstreamQuotaLimited()) {
            try { refreshAll(); } catch (Exception ex) {
                log.warn("[GALLERY] 전체 갱신 실패 (stale 반환): {}", ex.getMessage());
            }
            snap = getSnapshot(ALL_KEY);
        }
        return take(snap.photos, limit);
    }

    @Override
    public List<TourGallery> fetchByKeyword(String keyword, int limit) {
        if (!isConfigured()) return List.of();
        if (keyword == null || keyword.isBlank()) return fetchAll(limit);
        String key = keyword.trim().toLowerCase(Locale.ROOT);

        CacheSnapshot snap = cache.get(key);
        if (isUpstreamQuotaLimited()) {
            if (snap != null && snap.photos != null && !snap.photos.isEmpty()) {
                return take(snap.photos, limit);
            }
            return take(filterGalleryFromAllCache(keyword.trim()), limit);
        }

        // 캐시 히트 & 완전 로드 & 아직 신선 → 즉시 반환
        if (snap != null && !snap.partial && !isStale(snap)) {
            return take(snap.photos, limit);
        }

        // 캐시가 전혀 없을 때: 1페이지만 동기 로드해서 즉시 응답 (Heroku 30s timeout 회피)
        // + 나머지 페이지는 백그라운드로 적재 → 다음 호출에서 전체 반환.
        // gallerySearchList1 은 짧은 광역명(예: "서울")에서 0건인 경우가 있어 정식명·전체캐시 폴백을 둔다.
        if (snap == null) {
            String trimmed = keyword.trim();
            PageResult firstHit = null;
            String apiSearchUsed = trimmed;

            for (String variant : gallerySearchKeywordVariants(trimmed)) {
                if (isUpstreamQuotaLimited()) break;
                PageResult pr = requestPage(searchUrl, Map.of("keyword", variant), 1);
                if (pr != null && !pr.items.isEmpty()) {
                    firstHit = pr;
                    apiSearchUsed = variant;
                    break;
                }
            }

            if (firstHit == null || firstHit.items.isEmpty()) {
                List<TourGallery> fromAll = filterGalleryFromAllCache(trimmed);
                if (fromAll.isEmpty()) {
                    return List.of();
                }
                List<TourGallery> partial = Collections.unmodifiableList(new ArrayList<>(fromAll));
                galleryKeywordApiForm.remove(key);
                cache.put(key, new CacheSnapshot(partial, Instant.now().toEpochMilli(), false));
                log.info("[GALLERY] 키워드={} 검색 0건 → 전체 목록 부분일치 {}건", trimmed, partial.size());
                return take(partial, limit);
            }

            List<TourGallery> partial = Collections.unmodifiableList(new ArrayList<>(firstHit.items));
            boolean needMore = firstHit.totalCount > partial.size();
            galleryKeywordApiForm.put(key, apiSearchUsed);
            cache.put(key, new CacheSnapshot(partial, Instant.now().toEpochMilli(), needMore));
            if (needMore) {
                scheduleKeywordRefresh(apiSearchUsed, key);
            }
            return take(partial, limit);
        }

        // 캐시는 있으나 partial 이거나 stale → 일단 가진 것을 돌려주고 백그라운드 갱신 예약
        String apiKw = galleryKeywordApiForm.getOrDefault(key, keyword.trim());
        scheduleKeywordRefresh(apiKw, key);
        return take(snap.photos, limit);
    }

    private void scheduleKeywordRefresh(String apiSearchKeyword, String cacheKey) {
        CompletableFuture.runAsync(() -> {
            try {
                refreshByKeyword(apiSearchKeyword, cacheKey);
            } catch (Exception ex) {
                log.warn("[GALLERY] 백그라운드 키워드 갱신 실패 keyword={} err={}", apiSearchKeyword, ex.getMessage());
            }
        });
    }

    private synchronized void refreshAll() {
        if (isUpstreamQuotaLimited()) {
            log.info("[GALLERY] 할당량 제한 — 전체 갱신 생략");
            return;
        }
        List<TourGallery> photos = requestAllPages(listUrl, Map.of(), MAX_PAGES_ALL);
        if (photos == null) {
            log.warn("[GALLERY] 전체 로드 실패 - 캐시 유지(다음 요청에서 재시도)");
            return;
        }
        cache.put(ALL_KEY, new CacheSnapshot(photos, Instant.now().toEpochMilli(), false));
        log.info("[GALLERY] 전체 캐시 갱신 - {} 건", photos.size());
    }

    private synchronized void refreshByKeyword(String keyword, String cacheKey) {
        if (isUpstreamQuotaLimited()) {
            log.info("[GALLERY] 할당량 제한 — 키워드 갱신 생략 keyword={}", keyword);
            return;
        }
        List<TourGallery> photos = requestAllPages(searchUrl, Map.of("keyword", keyword), MAX_PAGES_KEYWORD);
        if (photos == null) {
            log.warn("[GALLERY] 키워드={} 로드 실패 - 캐시 저장 스킵", keyword);
            return;
        }
        if (cache.size() >= MAX_KEYWORD_CACHE) {
            // 가장 오래된 항목 1개 제거 (근사치 LRU)
            cache.entrySet().stream()
                    .filter(e -> !e.getKey().equals(ALL_KEY))
                    .min((a, b) -> Long.compare(a.getValue().loadedAtEpochMs, b.getValue().loadedAtEpochMs))
                    .ifPresent(e -> {
                        String rk = e.getKey();
                        cache.remove(rk);
                        galleryKeywordApiForm.remove(rk);
                    });
        }
        cache.put(cacheKey, new CacheSnapshot(photos, Instant.now().toEpochMilli(), false));
        log.info("[GALLERY] 키워드={} 캐시 갱신 - {} 건", keyword, photos.size());
    }

    /**
     * /photo-gallery 등 UI 단축 지명 → KTO 검색에 잘 걸리는 순서(정식 행정명 우선).
     */
    private static List<String> gallerySearchKeywordVariants(String keyword) {
        String k = keyword == null ? "" : keyword.trim();
        if (k.isEmpty()) return List.of();
        LinkedHashSet<String> out = new LinkedHashSet<>();
        switch (k) {
            case "서울" -> {
                out.add("서울특별시");
                out.add("서울시");
                out.add("서울");
            }
            case "부산" -> {
                out.add("부산광역시");
                out.add("부산");
            }
            case "대구" -> {
                out.add("대구광역시");
                out.add("대구");
            }
            case "인천" -> {
                out.add("인천광역시");
                out.add("인천");
            }
            case "광주" -> {
                out.add("광주광역시");
                out.add("광주");
            }
            case "대전" -> {
                out.add("대전광역시");
                out.add("대전");
            }
            case "울산" -> {
                out.add("울산광역시");
                out.add("울산");
            }
            case "세종" -> {
                out.add("세종특별자치시");
                out.add("세종시");
                out.add("세종");
            }
            case "경기" -> {
                out.add("경기도");
                out.add("경기");
            }
            case "강원" -> {
                out.add("강원특별자치도");
                out.add("강원도");
                out.add("강원");
            }
            case "충북" -> {
                out.add("충청북도");
                out.add("충북");
            }
            case "충남" -> {
                out.add("충청남도");
                out.add("충남");
            }
            case "전북" -> {
                out.add("전북특별자치도");
                out.add("전라북도");
                out.add("전북");
            }
            case "전남" -> {
                out.add("전라남도");
                out.add("전남");
            }
            case "경북" -> {
                out.add("경상북도");
                out.add("경북");
            }
            case "경남" -> {
                out.add("경상남도");
                out.add("경남");
            }
            case "제주" -> {
                out.add("제주특별자치도");
                out.add("제주도");
                out.add("제주");
            }
            default -> out.add(k);
        }
        return List.copyOf(out);
    }

    private List<TourGallery> filterGalleryFromAllCache(String userKeyword) {
        String needle = normCompact(userKeyword);
        if (needle.isEmpty()) return List.of();
        CacheSnapshot all = getSnapshot(ALL_KEY);
        if (all.photos == null || all.photos.isEmpty()) return List.of();
        return all.photos.stream()
                .filter(g -> fieldMatches(g.getTitle(), needle)
                        || fieldMatches(g.getPhotoLocation(), needle)
                        || fieldMatches(g.getSearchKeyword(), needle))
                .collect(Collectors.toList());
    }

    private static String normCompact(String s) {
        if (s == null) return "";
        return s.replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
    }

    private static boolean fieldMatches(String field, String needleCompact) {
        if (field == null || field.isBlank()) return false;
        return normCompact(field).contains(needleCompact);
    }

    /**
     * totalCount 기반으로 페이지를 전부 순회해 한 번에 적재한다.
     * - 1페이지를 먼저 받아 totalCount 를 확인하고 남은 페이지를 순차 호출.
     * - 첫 페이지 자체가 실패면 {@code null} 반환 → 호출자가 음성 캐시를 저장하지 않게.
     * - 중간 페이지가 실패하면 지금까지 모은 것을 반환(부분 복구).
     * - 일일 쿼터 1,000회 고려: 전체(~31페이지) + 키워드 수 개 수준 → 넉넉.
     */
    private List<TourGallery> requestAllPages(String baseUrl, Map<String, String> extraParams, int maxPages) {
        PageResult first = requestPage(baseUrl, extraParams, 1);
        if (first == null) return null; // 파싱/네트워크 실패 - 호출자가 캐시 저장 스킵

        List<TourGallery> acc = new ArrayList<>(first.items);
        int totalCount = first.totalCount;
        if (totalCount <= first.items.size()) {
            return Collections.unmodifiableList(acc);
        }

        int totalPages = (int) Math.min(
                maxPages,
                (long) Math.ceil(totalCount / (double) MAX_PAGE_SIZE));

        for (int page = 2; page <= totalPages; page++) {
            PageResult pr = requestPage(baseUrl, extraParams, page);
            if (pr == null || pr.items.isEmpty()) {
                log.warn("[GALLERY] page={} 빈/실패 - 지금까지 {}건으로 마감", page, acc.size());
                break;
            }
            acc.addAll(pr.items);
        }
        log.info("[GALLERY] 페이지 순회 완료 - totalCount={} 로드={} (maxPages={})",
                totalCount, acc.size(), maxPages);
        return Collections.unmodifiableList(acc);
    }

    private PageResult requestPage(String baseUrl, Map<String, String> extraParams, int pageNo) {
        StringBuilder sb = new StringBuilder(baseUrl);
        sb.append(baseUrl.contains("?") ? "&" : "?");
        sb.append("serviceKey=").append(serviceKey);
        sb.append("&_type=json");
        sb.append("&MobileOS=ETC");
        sb.append("&MobileApp=touraz-dvdholic");
        sb.append("&numOfRows=").append(MAX_PAGE_SIZE);
        sb.append("&pageNo=").append(pageNo);
        extraParams.forEach((k, v) -> sb.append('&').append(k).append('=')
                .append(URLEncoder.encode(v, StandardCharsets.UTF_8)));

        String raw;
        String urlForLog = sb.toString().replaceAll("serviceKey=[^&]+", "serviceKey=***");
        try {
            HttpHeaders headers = new HttpHeaders();
            headers.add(HttpHeaders.ACCEPT, "application/json");
            // RestTemplate 의 String uri 오버로드는 URI 템플릿으로 해석되어
            // 이미 %-인코딩된 한글 keyword 가 이중 인코딩된다. URI 로 감싸 재인코딩 차단.
            URI uri = URI.create(sb.toString());
            raw = httpClient.requestUri(uri, HttpMethod.GET, headers);
        } catch (Exception ex) {
            if (looksLikeQuota(ex.getMessage())) {
                markQuotaLimited(ex.getMessage());
            }
            log.error("[GALLERY] 호출 실패 page={} url={} err={}", pageNo, urlForLog, ex.getMessage());
            return null;
        }

        if (raw == null || raw.isBlank()) {
            log.warn("[GALLERY] 빈 응답 page={}", pageNo);
            return null;
        }

        // 서비스 키 미승인/쿼터 초과 시 비-JSON (XML / "Forbidden") 응답이 올 수 있음
        String trimmed = raw.trim();
        if (looksLikeQuota(trimmed)) {
            markQuotaLimited("body");
            return null;
        }
        if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
            log.warn("[GALLERY] 비-JSON 응답 (미승인/쿼터 초과 가능) page={} prefix={}",
                    pageNo, trimmed.substring(0, Math.min(80, trimmed.length())));
            return null;
        }

        VisitKoreaGalleryResponse parsed;
        try {
            // KTO 응답이 결과 0건일 때 "items":"", "items": "", "item":"" 등 빈 문자열로 내려오므로
            // Jackson 이 객체 자리에서 coercion 에러를 내지 않도록 미리 null 로 치환.
            String safe = trimmed
                    .replaceAll("\"items\"\\s*:\\s*\"\\s*\"", "\"items\":null")
                    .replaceAll("\"item\"\\s*:\\s*\"\\s*\"", "\"item\":null");
            parsed = ObjectMapperUtil.toObject(safe, VisitKoreaGalleryResponse.class);
        } catch (Exception ex) {
            log.error("[GALLERY] 파싱 실패 page={} err={}", pageNo, ex.getMessage());
            return null;
        }

        if (parsed == null || parsed.getResponse() == null
                || parsed.getResponse().getBody() == null) {
            return new PageResult(List.of(), 0);
        }

        VisitKoreaGalleryResponse.Body body = parsed.getResponse().getBody();
        int totalCount = body.getTotalCount() != null ? body.getTotalCount() : 0;

        if (body.getItems() == null || body.getItems().getItem() == null) {
            return new PageResult(List.of(), totalCount);
        }

        List<TourGallery> list = body.getItems().getItem().stream()
                .filter(i -> i.getGalWebImageUrl() != null && !i.getGalWebImageUrl().isBlank())
                .map(VisitKoreaGalleryHttpClient::toDomain)
                .collect(Collectors.toList());
        if (list.isEmpty() && !extraParams.isEmpty()) {
            // 키워드 검색이 0건일 때 실제 API 가 돌려준 raw 를 찍어 원인 추적
            String preview = trimmed.length() > 320 ? trimmed.substring(0, 320) : trimmed;
            log.warn("[GALLERY] 0건 응답 page={} totalCount={} url={} raw-prefix={}",
                    pageNo, totalCount, urlForLog, preview);
        }
        return new PageResult(list, totalCount);
    }

    private static TourGallery toDomain(VisitKoreaGalleryResponse.Item i) {
        String img = secureGalleryImageUrl(i.getGalWebImageUrl());
        return TourGallery.builder()
                .galContentId(i.getGalContentId())
                .galContentTypeId(i.getGalContentTypeId())
                .title(i.getGalTitle())
                .photographer(i.getGalPhotographer())
                .photoMonth(i.getGalPhotographyMonth())
                .photoLocation(i.getGalPhotographyLocation())
                .searchKeyword(i.getGalSearchKeyword())
                .imageUrl(img)
                .thumbnailUrl(toGalleryThumbUrl(img))
                .createdTime(i.getCreatedtime())
                .modifiedTime(i.getModifiedtime())
                .build();
    }

    /** KTO 갤러리 URL은 http 로 내려오는 경우가 많아 HTTPS 사이트에서 mixed-content 차단 → https 로 승격 */
    private static String secureGalleryImageUrl(String url) {
        if (url == null || url.isBlank()) return url;
        if (url.regionMatches(true, 0, "http://", 0, 7)) {
            return "https://" + url.substring(7);
        }
        return url;
    }

    /**
     * PhotoGalleryService1 은 썸네일 필드가 없다. CMS 원본({@code _image2_})을
     * 목록용 저해상도({@code _image3_})로 치환해 카드 로딩을 줄인다. 패턴이 없으면 원본 유지.
     */
    static String toGalleryThumbUrl(String img) {
        if (img == null || img.isBlank()) return img;
        if (img.contains("_image2_")) {
            return img.replace("_image2_", "_image3_");
        }
        return img;
    }

    private CacheSnapshot getSnapshot(String key) {
        return cache.getOrDefault(key, CacheSnapshot.empty());
    }

    private boolean isStale(CacheSnapshot snap) {
        if (snap == null || snap.photos.isEmpty()) return true;
        long ageMin = (Instant.now().toEpochMilli() - snap.loadedAtEpochMs) / 60_000L;
        return ageMin >= cacheMinutes;
    }

    private static <T> List<T> take(List<T> list, int limit) {
        if (list == null) return List.of();
        if (limit <= 0 || limit >= list.size()) return list;
        return list.subList(0, limit);
    }

    /**
     * photos: 현재 캐시된 항목들
     * loadedAtEpochMs: 캐시 적재 시각 (ms)
     * partial: true 면 "첫 페이지만 실려있는 부분 캐시" 상태 → 다음 호출에서 백그라운드 풀 갱신.
     */
    private record CacheSnapshot(List<TourGallery> photos, long loadedAtEpochMs, boolean partial) {
        static CacheSnapshot empty() { return new CacheSnapshot(List.of(), 0L, false); }
    }

    /** 단일 페이지 응답 묶음 (items + 서버 측 totalCount). */
    private record PageResult(List<TourGallery> items, int totalCount) {}
}
