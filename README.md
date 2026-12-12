# SynTeX

AI destekli, bilgisayarında yerel çalışan bir LaTeX editörü. Akademik makale yazmak ve taslağı tek tıkla farklı dergi formatlarına dönüştürmek için geliştiriliyor.

## Şu an neler var

**Editör ve derleme (Adım 1)**
- LaTeX renklendirmeli editör (CodeMirror 6), satır kaydırma, dosyalar arası geçişte geri alma geçmişi korunur
- **Ctrl+S** ile kaydetme ve derleme, istersen yazarken otomatik derleme
- Yan panelde PDF önizleme (pdf.js): yakınlaştırma, yeniden derlemede kaydırma konumu korunur
- Derleme hataları ve uyarıları listelenir; tıklayınca ilgili satıra gidilir, hatalı satır editörde işaretlenir

**Proje ve kaynakça yönetimi (Adım 2)**
- Yeni proje oluşturma (Türkçe karakter destekli şablonla)
- Dosya oluşturma (`sections/intro.tex` gibi klasör yollarıyla), yeniden adlandırma/taşıma, silme
  (silinenler `.syntex/trash` klasörüne taşınır, kalıcı silinmez), ana dosya seçimi
- Dosya yükleme: düğmeyle ya da sürükle-bırak; şekiller `figures/` klasörüne, adları LaTeX'e uygun hale getirilerek
  (`Şekil 1.PNG` → `figures/Sekil-1.png`) kaydedilir
- Görsel önizleme ve tek tıkla `figure` ortamı ekleme
- **DOI'den kaynak ekleme**: DOI ya da doi.org bağlantısı yapıştır, BibTeX girdisi düzenli biçimde ve
  çakışmayan bir anahtarla `.bib` dosyasına eklenir; istersen imlece `\cite{…}` de yerleştirilir.
  Aynı DOI ikinci kez eklenmeye çalışılırsa uyarır.
- Otomatik tamamlama: `\cite{` içinde kaynak anahtarları (yazar, yıl, başlık ile), `\ref{` içinde etiketler

**Dergi formatına dönüştürme (Adım 3)**
- **⇄ Dergiye dönüştür** düğmesi taslağı şu biçimlere çevirir:

  | Hedef | Sınıf | Ne yapılır |
  |---|---|---|
  | Physical Review B (Regular Article / Letter) | `revtex4-2` | yazar–kurum blokları, `\maketitle` özetten sonra, `acknowledgments` ortamı; anahtar kelimeler çıkarılır (APS, PhySH'i başvuruda seçtirir) |
  | ACS Nano (Article) | `achemso`, `ancac3` | TOC görseli, `\keywords` küçük harfe çevrilir, giriş başlığı kaldırılır, `suppinfo` / `acknowledgement` |
  | Nano Letters (Letter) | `achemso`, `nalefd` | isteğe bağlı olarak bölüm başlıkları yorum satırına çevrilir (beyan bölümleri korunur) |
  | Genel taslak | `article` + `authblk` | dergiden bağımsız, dönüştürülebilir yapı |

- Dönüştürmeden önce dergi kuralları denetlenir: özet uzunluğu (ACS Nano 250, Nano Letters 150 kelime),
  anahtar kelime sayısı (ACS Nano 5–7), PRB Letter için APS uzunluk kılavuzuna göre kelime eşdeğeri (4500),
  Nano Letters metin uzunluğu ve şekil sayısı, gerekli bölümler (Methods sonda), TOC görseli, Veri Erişilebilirlik
  Beyanı, özette atıf, `.bib` dosyasında olmayan atıflar ve başlığı eksik kaynaklar.
- Kaynak proje değişmez: sonuç `<proje>-prb`, `<proje>-acsnano`, `<proje>-nanolett` gibi yeni bir projeye yazılır.
  Aynı adda proje varsa onayınla eskisi `projects/.trash` klasörüne taşınır.
- Okunan yazar biçimleri: `authblk` (`\author[1]{…}` + `\affil[1]{…}`, yeni proje şablonu bunu kullanır),
  REVTeX/achemso (`\author` + `\affiliation` + `\email`) ve standart `\author{… \thanks{…} \and …}`.
  Sorumlu yazarın e-postası `\email{}` ya da `\thanks{}` içinden alınır.

> Dergi kuralları APS ve ACS'nin yazar rehberlerinden alındı ([PRB](https://journals.aps.org/prb/authors),
> [APS uzunluk kılavuzu](https://journals.aps.org/authors/length-guide),
> [ACS Nano](https://researcher-resources.acs.org/publish/author_guidelines?coden=ancac3),
> [Nano Letters](https://researcher-resources.acs.org/publish/author_guidelines?coden=nalefd)).
> Rehberler değişebilir; göndermeden önce kontrol et.

**AI özellikleri (Adım 4, Claude API)**
- **✨ AI ile düzelt**: derleme hata verince günlük panelinde çıkar. Claude hatalı dosyayı ve derleyici çıktısını okur,
  en küçük düzeltmeyi önerir; öneri satır satır fark olarak gösterilir, onaylarsan editöre uygulanır (Ctrl+Z ile geri alınır).
- **✨ Yazım asistanı** (<kbd>Ctrl+Shift+A</kbd>): seçili metni (seçim yoksa imlecin bulunduğu paragrafı) akademik dile
  çevirir, dilbilgisini düzeltir, kısaltır, Türkçeden İngilizceye çevirir ya da yazdığın talimatı uygular. Yanıt canlı akar,
  sonuç kelime düzeyinde fark olarak gösterilir. Kaybolan ya da eklenen `\cite`, `\ref`, `\label` ve formüller uyarılır.
- **AI içerik denetimi**: dönüştürme penceresinde makaleyi seçilen derginin beklentilerine göre okur (özetin kendi başına
  yeterliliği, yenilik ve önem vurgusu, desteklenmeyen iddialar, eksik yöntem ayrıntıları) ve alıntılı, önem sırasına
  göre bulgular verir. Sayım ve biçim kuralları zaten otomatik denetlendiği için tekrar edilmez.
- Model: Claude Opus 5.5. Bir istek güvenlik sınıflandırıcısına takılırsa API'nin sunucu tarafı yedek model özelliği
  (`fallbacks: "default"`) isteği uygun bir modelle yeniden çalıştırır.

> **AI bağlantısı:** En kolayı terminalde `ant auth login` çalıştırıp Claude Console hesabınla tarayıcıda giriş yapmak
> (anahtar gerekmez). Alternatif olarak `ANTHROPIC_API_KEY` ortam değişkenini ayarla ya da anahtarı uygulamadaki
> **AI** düğmesinden gir; o zaman anahtar `~/.config/syntex/settings.json` dosyasında yalnızca senin okuyabileceğin
> izinlerle saklanır. AI istekleri seçilen metni ya da makale içeriğini Anthropic'e gönderir ve API hesabından ücretlendirilir.

**PDF ↔ kaynak gezinmesi (Adım 5, SyncTeX)**
- PDF önizlemede bir yere **çift tıkla**: editör o metni üreten dosyayı ve satırı açar, satır kısa süre vurgulanır
  (`\input` ile eklenen bölüm dosyaları dahil).
- Editörde imleç bir satırdayken **Alt+Enter** ya da **PDF'te göster →**: PDF o konuma kayar ve satır sarıyla vurgulanır.
- Konumlar son derlemeye göredir; kaydedilmemiş değişiklik varsa satırlar kayabilir, önce Ctrl+S ile derle.
  Derleme hata satırına tıklayınca da satır vurgulanır.

## Kurulum

Gerekenler: Node.js 22+ ve [Tectonic](https://tectonic-typesetting.github.io).

```bash
npm install
```

### Tectonic

Tectonic tek bir çalıştırılabilir dosyadan oluşur ve eksik LaTeX paketlerini ilk kullanımda kendisi indirir. SynTeX onu şu sırayla arar:

1. `TECTONIC` ortam değişkeni
2. `bin/tectonic` (bu klasör)
3. `PATH`

Linux x86_64 için:

```bash
curl -L -o /tmp/tectonic.tar.gz "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-unknown-linux-musl.tar.gz"
tar -xzf /tmp/tectonic.tar.gz -C bin/
```

İlk derleme paketleri indirdiği için birkaç dakika sürebilir; sonraki derlemeler birkaç saniyedir.

> **Türkçe karakterler:** Tectonic XeTeX motorunu kullanır. `\usepackage[T1]{fontenc}` tek başına XeTeX'te
> ş, ğ, ı harflerini basamaz. Yeni proje şablonu bunu `iftex` ile çözer: XeTeX'te `fontspec`, pdfLaTeX'te
> `fontenc`/`inputenc` yüklenir; böylece aynı dosya dergi gönderim sistemlerinde de derlenir.

## Çalıştırma

### Masaüstü uygulaması

```bash
npm run desktop
```

Arayüzü derler ve SynTeX'i kendi penceresinde açar. Sunucu uygulamanın içinde çalışır, ayrıca bir şey başlatmak gerekmez.

- **Projeler** belgeler klasöründeki `SynTeX` klasöründe durur (bu bilgisayarda `~/Documents/SynTeX`).
  Geliştirme sürümü ilk açılışta depodaki `projects/` klasörünü oraya **kopyalar**; depodaki kopya olduğu gibi kalır
  ve sonrasında ikisi eşitlenmez. Başka bir klasör için `SYNTEX_PROJECTS` ortam değişkenini ayarla.
  **Dosya → Projeler klasörünü aç** klasörü dosya yöneticisinde açar.
- DOI ve dergi rehberi bağlantıları sistem tarayıcısında, **PDF'i aç** ayrı bir pencerede açılır.
- Kaydedilmemiş değişiklik varken pencereyi kapatırsan onay sorulur. Pencere boyutu ve konumu hatırlanır.
- Uygulama menüden başlatıldığında kabuk ortam değişkenlerini (`.bashrc` içindeki `ANTHROPIC_API_KEY` gibi) görmez:
  AI için `ant auth login` ya da uygulamadaki **AI** düğmesini kullan.

**Paketleme (Linux):**

```bash
npm run dist:linux
```

`desktop/release/SynTeX-<sürüm>-x86_64.AppImage` dosyasını üretir (~140 MB). Tectonic `bin/tectonic` klasöründen pakete
eklenir, bu yüzden kurulacak bilgisayarda ayrıca gerekmez; paketlemeden önce `bin/tectonic` dosyasının var olduğundan emin ol.

### Tarayıcıda (geliştirme)

```bash
npm run dev
```

Ardından tarayıcıda http://127.0.0.1:5173 adresini aç. Bu modda projeler depodaki `projects/` klasöründedir.
Testler için `npm test`, tür denetimi için `npm run typecheck`. Sunucu yalnızca bu bilgisayardan erişilebilir (`127.0.0.1`).

## Yapı

```
desktop/  Electron kabuğu: sunucuyu kendi sürecinde başlatır (src/main.ts), esbuild ile paketler (build.mjs),
          electron-builder ayarları (electron-builder.yml)
server/   Fastify sunucusu: proje/dosya işlemleri, yükleme, DOI sorgusu, Tectonic ile derleme,
          dergi dönüştürme (src/convert: ayrıştırıcı, dergi profilleri, kural denetimi),
          Claude API (src/ai: hata düzeltme, yazım asistanı, içerik denetimi), SyncTeX (src/synctex.ts)
web/      React arayüzü: editör, PDF önizleme, derleme günlüğü, dosya ağacı, pencereler
shared/   Sunucu ve arayüzün ortak kodu (BibTeX ayrıştırıcı, kelime farkı)
projects/ Makale projeleri (derleme çıktıları her projenin .syntex/ klasöründe)
```

## Yol haritası

1. ~~MVP: editör, derleme, PDF önizleme~~
2. ~~Proje ve kaynakça yönetimi: yeni proje/dosya oluşturma, görsel yükleme, DOI'den BibTeX~~
3. ~~Dergi dönüştürme: PRB, ACS Nano, Nano Letters~~ (sonra: diğer dergiler)
4. ~~AI özellikleri: yazım asistanı, hata düzeltme, dergi kurallarının denetimi~~
5. Cilalama: ~~SyncTeX (PDF ↔ kaynak)~~, ~~masaüstü paketi (Linux AppImage)~~ (sonra: .deb, Windows/macOS)
