package com.ssafy.jjtrip.common.util;

import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.io.Decoders;
import io.jsonwebtoken.security.Keys;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.Key;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;

public class LoadTestTokenGenerator {

    private static final String ACCOUNTS = """
            WITH candidates AS (
                SELECT id, email, nickname FROM user
                WHERE email REGEXP '^normal_user_[0-9]+@trit[.]com$'
                ORDER BY id LIMIT 1500
            )
            SELECT c.id, c.email, c.nickname, COUNT(up.user_id) AS influencers
            FROM candidates c
            LEFT JOIN friendship f ON f.user_id_a = c.id
            LEFT JOIN user_profile up ON up.user_id = f.user_id_b AND up.friends_count >= 5000
            GROUP BY c.id, c.email, c.nickname
            ORDER BY influencers, c.id
            """;

    private static String required(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) throw new IllegalStateException("Missing " + name);
        return value;
    }

    private static final long EXPIRE_TIME = 864000000L;

    public static void main(String[] args) throws Exception {
        byte[] keyBytes = Decoders.BASE64.decode(required("APP_JWT_SECRET"));
        Key key = Keys.hmacShaKeyFor(keyBytes);

        String dbUrl = required("TRIT_BENCH_DB_URL");
        String dbUser = required("TRIT_BENCH_DB_USER");
        String dbPass = required("TRIT_BENCH_DB_PASSWORD");
        int heavyMin = 0;
        int heavyMax = 0;

        List<String> tokens = new ArrayList<>();

        try (Connection conn = DriverManager.getConnection(dbUrl, dbUser, dbPass);
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(ACCOUNTS)) {

            Date now = new Date();
            Date expiry = new Date(now.getTime() + EXPIRE_TIME);

            while (rs.next()) {
                long id = rs.getLong("id");
                String email = rs.getString("email");
                String nickname = rs.getString("nickname");

                String token = Jwts.builder()
                        .setSubject(email)
                        .claim("id", id)
                        .claim("nickname", nickname)
                        .claim("role", "USER")
                        .setIssuedAt(now)
                        .setExpiration(expiry)
                        .signWith(key)
                        .compact();

                tokens.add(token);
                if (tokens.size() == 1486) heavyMin = rs.getInt("influencers");
                heavyMax = rs.getInt("influencers");
            }
        }

        if (tokens.size() != 1500) throw new IllegalStateException("Expected 1500 test accounts");
        var dir = Paths.get("load-tests");
        if (!Files.isDirectory(dir)) throw new IllegalStateException("Run from the repository root");
        var temp = Files.createTempFile(dir, "tokens-", ".json");
        try {
            Files.writeString(temp, new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(tokens));
            Files.move(temp, dir.resolve("tokens_1500.json"), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temp);
        }
        System.out.println("GENERATED_TOKENS_COUNT=" + tokens.size());
        System.out.println("TOP_15_INFLUENCER_FRIENDS=" + heavyMin + ".." + heavyMax);
    }
}
