package fast.campus.netplix.admin;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.io.Decoders;
import io.jsonwebtoken.security.Keys;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;

import javax.crypto.SecretKey;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.Optional;

@Slf4j
@Service
@RequiredArgsConstructor
public class AdminService implements AdminLoginUseCase, AdminDashboardUseCase {

    private final AdminAuthPort adminAuthPort;
    private final AdminDashboardPort adminDashboardPort;
    private final InsertAccessLogPort insertAccessLogPort;

    private static final BCryptPasswordEncoder BCRYPT = new BCryptPasswordEncoder();
    /** 일반 회원 JWT와 구분. 같은 서명 키를 쓰므로 claim 이 없으면 관리자 토큰으로 인정하지 않는다. */
    private static final String ADMIN_TOKEN_TYPE = "admin";
    private static final Duration TOKEN_TTL = Duration.ofHours(24);

    @Value("${jwt.secret}")
    private String secretKey;

    @Override
    public AdminLoginResult login(String adminId, String password) {
        log.info("[Admin Login] adminId='{}', password length={}", adminId, password != null ? password.length() : 0);
        Optional<AdminAuthInfo> opt = adminAuthPort.findByAdminIdOrEmail(adminId);
        log.info("[Admin Login] DB lookup result: present={}", opt.isPresent());
        if (opt.isEmpty()) {
            log.warn("[Admin Login] admin not found for id='{}'", adminId);
            throw new RuntimeException("아이디 또는 비밀번호가 올바르지 않습니다.");
        }
        AdminAuthInfo info = opt.get();
        boolean passwordMatch = BCRYPT.matches(password, info.hashedPassword());
        log.info("[Admin Login] password match={}, hash prefix={}", passwordMatch,
                info.hashedPassword() != null ? info.hashedPassword().substring(0, Math.min(10, info.hashedPassword().length())) : "null");
        if (!passwordMatch) {
            throw new RuntimeException("아이디 또는 비밀번호가 올바르지 않습니다.");
        }
        return new AdminLoginResult(issueToken(info.adminId()));
    }

    @Override
    public Optional<String> validateToken(String token) {
        if (token == null || token.isBlank()) return Optional.empty();
        try {
            Claims claims = Jwts.parser()
                    .setSigningKey(signingKey())
                    .build()
                    .parseClaimsJws(token)
                    .getPayload();
            if (!ADMIN_TOKEN_TYPE.equals(claims.get("tokenType", String.class))) {
                return Optional.empty();
            }
            String adminId = claims.get("adminId", String.class);
            if (adminId == null || adminId.isBlank()) return Optional.empty();
            return Optional.of(adminId);
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    /**
     * 토큰을 프로세스 메모리에 두면 Heroku 다이노가 잠들었다 깨어날 때마다 로그인이 풀린다.
     * 서명한 JWT 라서 어느 인스턴스에서나, 재시작 후에도 만료 전까지 검증된다.
     */
    private String issueToken(String adminId) {
        Instant now = Instant.now();
        return Jwts.builder()
                .claim("tokenType", ADMIN_TOKEN_TYPE)
                .claim("adminId", adminId)
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(TOKEN_TTL)))
                .signWith(signingKey())
                .compact();
    }

    private SecretKey signingKey() {
        byte[] keyBytes = Decoders.BASE64.decode(secretKey);
        if (keyBytes.length < 32) {
            keyBytes = java.util.Arrays.copyOf(keyBytes, 32);
        }
        return Keys.hmacShaKeyFor(keyBytes);
    }

    @Override
    public List<AdminInfo> getAdmins() {
        return adminDashboardPort.findAllAdmins();
    }

    @Override
    public List<AdminUserInfo> getUsers() {
        return adminDashboardPort.findAllUsers();
    }

    @Override
    public List<AccessLogInfo> getAccessLogs() {
        return adminDashboardPort.findAllAccessLogs();
    }

    @Override
    public List<DailyStatsInfo> getDailyStats() {
        return adminDashboardPort.findAllDailyStats();
    }

    @Override
    public void logAccess(String userId, String userAgent, String reqIp) {
        String platform = detectPlatform(userAgent);
        insertAccessLogPort.insertAccessLog(userId, platform, reqIp);
    }

    private String detectPlatform(String userAgent) {
        if (userAgent == null) return "UNKNOWN";
        String ua = userAgent.toLowerCase();
        if (ua.contains("android")) return "ANDROID";
        if (ua.contains("iphone") || ua.contains("ipad") || ua.contains("ios")) return "IOS";
        if (ua.contains("mozilla") || ua.contains("chrome") || ua.contains("safari") || ua.contains("firefox")) return "WEB";
        return "UNKNOWN";
    }
}
