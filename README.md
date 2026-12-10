# Lichess Coach

Lichess oyunlarını tarayıcıda Stockfish ile analiz eder, hatalarından kişisel alıştırmalar çıkarır.

**Canlı sayfa:** https://yasirkzlky.github.io/lichess-coach/

## Nasıl çalışır

1. Kullanıcı adı, oyun sayısı (10–1.000, hazır seçenekler 50 / 100 / 200 / 500), tempo ve isteğe bağlı tarih aralığı seçilir.
2. Son puanlı oyunlar Lichess'in herkese açık API'sinden akışla indirilir (`/api/games/user/{kullanıcı}`).
3. Her pozisyon tarayıcıda çalışan Stockfish 10 (WASM) ile değerlendirilir. Çekirdek sayısına göre 1–4 motor paralel çalışır.
4. Büyük kayıplar (kazanma olasılığında 15+ puanlık düşüş açılışta, 25+ sonrasında) daha derin incelenir; açıklaması yazılabilen pozisyonlar alıştırma olur.
5. Rapor: evreye ve kalan süreye göre hata oranı, açılışlara göre puan, aynı pozisyonda tekrar eden hatalar.
6. Setler: açılış, oyun ortası, oyun sonu ve "kazanılmış oyunu bitir" (motora karşı oynanır).
7. Her set Lichess Study'ye aktarılabilir: PGN dosyası olarak indirilir ya da Lichess ile giriş yapılıp (OAuth PKCE, sadece `study:write` izni) seçilen çalışmaya bölüm bölüm gönderilir. Bir çalışmaya en fazla 64 bölüm eklenir.

Sunucu yoktur. Oyunlar hiçbir yere gönderilmez; analiz sonuçları, ilerleme (aralıklı tekrar) ve Lichess oturum anahtarı tarayıcının `localStorage`'ında tutulur.

Lichess'e bağlanılamazsa oyunlar PGN dosyası olarak yüklenebilir.

## Bağlantıyla açma

`?u=kullanici&n=100&tc=blitz&from=2026-11-01&to=2026-11-30` parametreleri formu önceden doldurur. `tc`: `bullet`, `blitz`, `rapid`, `classical` (boşsa hepsi). `from` / `to` isteğe bağlıdır.

## Dosyalar

- `index.html`: sayfa ve stiller
- `app.js`: indirme, analiz, rapor ve alıştırma tahtası

## Kullanılan açık kaynak

jsDelivr üzerinden yüklenir:

- [stockfish.js 10.0.2](https://github.com/nmrugg/stockfish.js) (GPL-3.0)
- [chess.js 0.10.3](https://github.com/jhlywa/chess.js) (BSD-2-Clause)
- [chessground 9.1.1](https://github.com/lichess-org/chessground) cburnett taş seti (taşlar: Colin M.L. Burnett, CC BY-SA 3.0)

Lichess ile resmî bir bağlantısı yoktur.
