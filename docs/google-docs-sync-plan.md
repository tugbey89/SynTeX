# Google Docs senkronizasyonu — uygulama planı

SynTeX'te ortak çalışma: projenin metin dosyaları Google Drive'daki Google Doc'larla sürekli senkronize olur.
Herkes kendi bilgisayarında SynTeX kullanır, derlemeyi kendi bilgisayarında yapar.

**Hedef:**
- Ortak depo, sürüm geçmişi, Google ile paylaşım.
- Değişiklikler birkaç saniye gecikmeyle diğerlerine gelir.
- "Kim hangi dosyada, hangi satırda" bilgisi görünür.

**Hedef değil:**
- Harf harf canlı yazma ve başkalarının imlecini görmek. Google Docs API bunu vermiyor; o özellik yalnızca Google'ın tarayıcıdaki editöründe var.
- Google Docs'u SynTeX'in içine gömmek.

## Seçilen yaklaşım (kısaca)

- **Drive'da proje:** her proje için bir Drive klasörü.
  - Her metin dosyası (`.tex`, `.bib`, `.sty`, `.cls`, `.bst`, `.txt`) ayrı bir Google Doc; içinde düz metin, her satır bir paragraf.
  - Şekiller ve diğer ikili dosyalar normal Drive dosyası.
  - Alt klasörler Drive'da alt klasör olur.
- **Senkronizasyon sunucuda çalışır** (`server/`, Electron'da main process). Tarayıcı tarafına (web/) Google tokenı hiç gitmez.
- **Yerel değişiklikler:** SynTeX bağlı projede otomatik kaydeder. Sunucu değişikliği görür, ~2 sn bekler, değişen kısmı Doc'a yazar.
- **Uzak değişiklikler:** sunucu ~3 sn'de bir Drive'a bakar. Değişen Doc'u okuyup diske yazar; editör yeniden yükler.
- **Compile:** önce bekleyen yerel değişiklikleri gönderir, sonra bütün Doc'ların son hâlini çeker, sonra derler.
- **Kim nerede:** her kullanıcı Drive klasöründeki `presence/` altına küçük bir JSON yazar (~10 sn'de bir); diğerleri bunları okur.

## 0. Önce doğrulanacaklar (küçük bir deneme ile, kod yazmadan önce)

Bunlar planın varsayımları. Her biri için kısa bir deneme yapın; sonuç farklıysa planı ona göre değiştirin.

1. **Ortak yazarın erişimi (`drive.file` + Google Picker).**
   - `drive.file` kapsamı uygulamaya yalnızca kendi oluşturduğu ya da kullanıcının seçtiği dosyalara erişim verir. Bu kapsam Google'da "hassas değil" sayılır; doğrulama süreci ve 7 günde bir yeniden giriş sorunu yok.
   - Ortak yazar, paylaşılan klasörü Picker ile seçince içindeki Doc'lara (ve sonradan eklenenlere) erişebiliyor mu?
   - Erişemiyorsa iki yol var:
     - Ortak yazar Picker'da klasördeki **dosyaları** da seçer.
     - Ya da `drive` kapsamı kullanılır. Bu "kısıtlı" bir kapsam: uygulama "Testing" durumunda kalır, en fazla 100 test kullanıcısı olur ve refresh token **7 günde bir** sona erer. Kullanıcının bir Google Workspace kuruluşu varsa "Internal" uygulama bu sorunu kaldırır.
2. **Picker'ın SynTeX içinde çalışması.**
   - Picker, Google'ın JavaScript'i; web arayüzünde (`http://127.0.0.1:<port>`) yüklenecek.
   - Gerekenler: bir API anahtarı, `setAppId(<proje numarası>)` ve sunucudan alınan access token. Token yalnızca Picker için ve kısa süreli verilir.
   - Electron'da çalıştığını doğrulayın.
3. **`writeControl.targetRevisionId` davranışı.** Docs API'de bu alanla gönderilen değişiklikler, o revizyondan sonra başkalarının yaptığı değişikliklerle Google tarafında birleştiriliyor (belgelere göre). İki istemciyle aynı paragrafa aynı anda yazarak doğrulayın. Çalışıyorsa çakışma mantığının çoğunu Google yapar.
4. **Google girişi.** Uygulama içi pencerede Google girişi engelleniyor. Giriş sistem tarayıcısında açılmalı: "installed app" akışı, loopback yönlendirme ve PKCE. Electron'da `shell.openExternal` ile.
5. **Hız sınırları.** 3 kişi, 10 dosya, 3 sn'lik yoklama ile Google Cloud konsolundaki kota sayfasına bakarak isteklerin sınırların altında kaldığını görün.

## 1. Google bağlantısı (OAuth)

- Google Cloud projesi kullanıcı tarafından açılır.
  - Drive API ve Google Docs API etkinleştirilir.
  - OAuth istemci türü "Desktop app" seçilir; Picker için bir API anahtarı alınır.
  - İstemci kimliği ve "secret" Google'a göre masaüstü uygulamalarında gizli sayılmaz. Yine de depoya yazmayın; `SYNTEX_GOOGLE_CLIENT_ID`, `SYNTEX_GOOGLE_CLIENT_SECRET` ve `SYNTEX_GOOGLE_API_KEY` ortam değişkenlerinden okunsun. Yayımlanan kurulum dosyalarına gömülmez; her araştırma grubu kendi istemcisini Drive penceresinden girer.
- Yeni modül: `server/src/google/auth.ts`.
  - `GET /api/google/status` → `{ connected, email, name }`.
  - `POST /api/google/connect` → yetki URL'si. Masaüstünde `shell.openExternal`, tarayıcıda `window.open` ile açılır.
  - `GET /api/google/callback` → kodu tokena çevirir. Loopback yönlendirme SynTeX'in kendi portuna gelir. `state` ve PKCE doğrulanır.
  - `POST /api/google/disconnect` → tokenı Google'da iptal eder ve siler.
- Token saklama: `CONFIG_DIR/google.json` (`server/src/paths.ts`). AI anahtarları gibi `0o600` ile yazılır (bkz. `server/src/ai/client.ts:179`). Refresh token web arayüzüne asla gönderilmez.
- Mevcut Host kontrolü (`server/src/index.ts`) callback için de geçerli kalmalı.

## 2. Projeyi bağlama

- **Paylaş (proje sahibi):** "Google Drive ile paylaş" düğmesi.
  - Drive'da `SynTeX – <proje adı>` klasörü oluşturulur.
  - Metin dosyaları Doc olarak, ikili dosyalar normal dosya olarak yüklenir.
  - Kök klasöre `syntex-project.json` yazılır: biçim sürümü, ana dosya, `yol → fileId` eşlemesi.
  - Sonra kullanıcıya klasörün Drive bağlantısı gösterilir. Paylaşımı kullanıcı Drive'ın kendi ekranından yapar; SynTeX kimseyi davet etmez.
- **Katıl (ortak yazar):** "Paylaşılan projeyi aç".
  - Picker ile klasör seçilir, sonra yerel bir klasör seçilir (ya da `projects/` altında oluşturulur).
  - Her şey indirilir; proje bağlı (linked) proje olarak eklenir (`server/src/links.ts`).
- **Yerel durum:** `<proje>/.syntex/gdrive.json`. `.syntex/` zaten senkronize edilmiyor ve dosya listesinde gizli. İçeriği:
  - klasör kimliği,
  - her dosya için `fileId`, son bilinen `revisionId` (Doc) ya da `md5Checksum` (ikili),
  - **taban metin**: son senkronize edilen içerik, üç yönlü birleştirme için.
- **Bağlantıyı kaldır:** yerel dosyalar kalır, `gdrive.json` silinir.

## 3. Senkronizasyon motoru — `server/src/google/sync.ts`

Bağlı her proje için bir döngü; proje SynTeX'te açıkken çalışır.

**Metin ↔ Doc dönüşümü** (`server/src/google/doctext.ts`, saf fonksiyonlar, test edilebilir):
- Okuma: `documents.get` → `body.content` içindeki paragrafların `textRun.content` birleşimi.
  - Sondaki zorunlu `\n` atılır.
  - `\u000b` (Docs'taki satır içi kırılma) `\n` yapılır.
- Docs indeksleri **UTF-16 kod birimi** cinsindendir ve gövde 1'den başlar. Türkçe karakterler tek birimdir, emoji ve bazı semboller ikidir; dönüşümde buna dikkat edin.
- Biçimlendirme (kalın vb.) yok sayılır.

**Yerelden Doc'a:**
1. Dosya diske yazılınca (`fs.watch` ya da mtime yoklama) 1,5–2 sn bekleyin.
2. `taban → yerel` farkını çıkarın. Bu karakter düzeyinde bir fark; `diff-match-patch` gibi bir kütüphane kullanılabilir.
3. Farkı `deleteContentRange` ve `insertText` isteklerine çevirin. İstekler sondan başa sıralanır ki indeksler kaymasın.
4. `batchUpdate` ile, `writeControl.targetRevisionId = taban revizyonu` olarak gönderin.
5. Ardından Doc'u yeniden okuyun. Google başkalarının değişiklikleriyle birleştirmiş olabilir. Okunan metin yerelden farklıysa diske yazın (aşağıdaki "Doc'tan yerele" adımı gibi). Yeni tabanı ve revizyonu kaydedin.

**Doc'tan yerele:**
1. ~3 sn'de bir Drive `changes.list` (bir `pageToken` ile) ya da klasördeki dosyaların `modifiedTime` değerlerine bakın.
2. Değişen Doc'ları okuyun.
3. Yerelde gönderilmemiş değişiklik yoksa uzak metni diske yazın. Varsa önce yerel değişiklikleri yukarıdaki gibi gönderin; birleştirmeyi Google yapar.
4. Yalnızca gerçekten çakışan bir durumda (ör. `targetRevisionId` çok eskiyse ve istek reddedilirse) taban/yerel/uzak üç yönlü birleştirme yapın. Birleştiremiyorsanız yerel sürümü `.syntex/history`'ye kaydedip uzak sürümü alın ve kullanıcıya bildirin. Hiçbir sürüm sessizce kaybolmamalı.

**Diğer işlemler:**
- **İkili dosyalar:** `md5Checksum` değişince indirin; yerelde değişince yükleyin.
- **Yeni / silinen / yeniden adlandırılan dosyalar:** Drive'da karşılığı yapılır.
  - Silme: Drive'da çöp kutusuna taşıma (kalıcı silme değil). Yerelde mevcut `.syntex/trash` kullanılır.
  - Yerel API'deki karşılıkları: `/file`, `/rename`, `/upload` (`server/src/index.ts`).
- **Çevrimdışı:** istekler başarısız olursa kuyrukta kalır. Bağlantı gelince aynı fark ve birleştirme mantığı çalışır.
- **Durum bilgisi:** `GET /api/projects/:project/sync` → son senkronizasyon zamanı, bekleyen değişiklik sayısı, hata. Bunu WebSocket (mevcut `@fastify/websocket`) ya da yoklamayla da verebilirsiniz.

**Compile:** `/api/projects/:project/compile` bağlı projede önce `flush()` çağırır: bekleyenleri gönderir, bütün Doc'ları çeker, sonra derler.

## 4. Editör tarafı — `web/src/App.tsx`

- **Otomatik kaydetme:** bağlı projede yazmaya ~1,5 sn ara verilince kaydedin (`writeFile` yardımcısı). Bugün kayıt yalnızca Ctrl+S ile oluyor; uzak değişikliklerle çakışma süresini kısaltmak için bu şart.
- **Diskten yeniden yükleme her zaman açık olsun.** `syncFromDisk` bugün yalnızca terminal açıkken çalışıyor; bağlı projede her zaman çalışmalı. Daha iyisi, sunucunun "şu dosya değişti" bildirimini WebSocket ile göndermesi.
- **Uzak değişikliği tüm metni değiştirerek değil, fark olarak uygulayın.** Bugün `editor.current?.setText(...)` kullanılıyor. Bunun yerine CodeMirror'a yalnızca değişen kısımları içeren bir transaction gönderin; böylece imleç yerinde kalır ve geri alma (undo) bozulmaz.
- **Arayüz:**
  - Üst çubukta senkronizasyon durumu: "Senkronize · 3 sn önce" / "Gönderiliyor…" / "Çevrimdışı".
  - Proje menüsünde "Google Drive ile paylaş", "Paylaşılan projeyi aç", "Drive'da aç", "Bağlantıyı kaldır".
- **Dikkat:** Doc tarayıcıda düzenlenirse Google'ın otomatik düzeltmeleri (kıvrık tırnak, uzun tire, `...`) LaTeX'i bozabilir.
  - Doc'tan gelen yeni satırlarda bu karakterler görülürse kullanıcıyı uyarın; sessizce değiştirmeyin. Türkçe metinde bilerek kullanılmış olabilirler.
  - "Paylaş" ekranında ortak yazarlara Doc'u tarayıcıda düzenleyecekleri zaman *Araçlar → Tercihler*'den otomatik düzeltmeleri kapatmalarını söyleyin.

## 5. Kim nerede (presence)

- Drive klasöründe `presence/<kullanıcı-kimliği>.json`: `{ name, color, file, line, updatedAt }`.
  - Dosya ya da satır değişince en geç ~10 sn içinde yazılır.
  - 60 sn'den eski kayıtlar gösterilmez.
  - Kullanıcı kimliği Google hesabının değişmeyen kimliği olsun, e-posta adresi değil.
- Diğerlerininkini yoklama döngüsünde okuyun.
- Gösterim:
  - üst çubukta renkli baş harfler,
  - dosya listesinde dosyanın yanında nokta,
  - editörde o satırın yanında renkli bir işaret ("Ayşe burada"; gerçek imleç değil).

## 6. Testler

- `doctext`: satır sonları, `\u000b`, UTF-16 indeksleri (Türkçe karakter, emoji), fark → `batchUpdate` istekleri (sondan başa sıralama).
- Üç yönlü birleştirme ve "hiçbir sürüm kaybolmaz" kuralı.
- Sahte bir yerel Google API sunucusuyla senkronizasyon döngüsü. `server/src/ai/ai.test.ts`'deki sahte sunucu yaklaşımı örnek alınabilir.
- Elle test: iki ayrı Google hesabı ve iki SynTeX ile şunlar:
  - aynı anda farklı dosyalar,
  - aynı dosyanın farklı yerleri,
  - aynı paragraf,
  - çevrimdışı düzenleme,
  - Doc'u tarayıcıda düzenleme,
  - şekil ekleme.

## 7. Aşamalar (her biri ayrı commit)

1. Doğrulama denemesi (bölüm 0) ve sonuçlarına göre kapsam kararı.
2. Google bağlantısı (bölüm 1).
3. Paylaş / katıl, yalnızca metin dosyaları, compile öncesi `flush` (bölüm 2, 3'ün metin kısmı).
4. Otomatik kaydetme, sürekli yeniden yükleme, fark olarak uygulama, durum göstergesi (bölüm 4).
5. İkili dosyalar ve dosya ekleme / silme / yeniden adlandırma.
6. Kim nerede (bölüm 5).
7. README: Google Cloud kurulum adımları, ortak yazarlar için kısa rehber.

## Kurallar ve dikkat edilecekler

- Google tokenı, istemci bilgileri ve kullanıcı e-postaları depoya ya da günlük kayıtlarına yazılmaz.
- SynTeX kimseyi davet etmez, paylaşım ayarlarını değiştirmez; paylaşım kullanıcının Drive'da yaptığı bir iş.
- Drive'da kalıcı silme yok; yalnızca çöp kutusu.
- Mevcut güvenlik kontrolleri (Host, Origin, terminal WebSocket kontrolleri) değişmez.
- Senkronizasyon yalnızca kullanıcının açıkça bağladığı projelerde çalışır; diğer projeler bugünkü gibi kalır.
- `.syntex/` klasörü Drive'a gönderilmez.
