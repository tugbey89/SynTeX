# SynTeX

AI destekli, bilgisayarında yerel çalışan bir LaTeX editörü. Akademik makale yazmak ve taslağı tek tıkla farklı dergi formatlarına dönüştürmek için geliştiriliyor.

## Şu an neler var (Adım 1: MVP)

- LaTeX renklendirmeli editör (CodeMirror 6), satır kaydırma, dosyalar arası geçişte geri alma geçmişi korunur
- **Ctrl+S** ile kaydetme ve derleme, istersen yazarken otomatik derleme
- Yan panelde PDF önizleme (pdf.js): yakınlaştırma, yeniden derlemede kaydırma konumu korunur
- Derleme hataları ve uyarıları listelenir; tıklayınca ilgili satıra gidilir, hatalı satır editörde işaretlenir
- Proje klasörleri: `projects/<proje-adı>/` (ana dosya `main.tex`)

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

İlk derleme paketleri indirdiği için uzun sürebilir; sonraki derlemeler hızlıdır.

## Çalıştırma

```bash
npm run dev
```

Ardından tarayıcıda http://127.0.0.1:5173 adresini aç. Sunucu yalnızca bu bilgisayardan erişilebilir (`127.0.0.1`).

## Yapı

```
server/   Fastify sunucusu: dosya okuma/yazma, Tectonic ile derleme, PDF servis
web/      React arayüzü: editör, PDF önizleme, derleme günlüğü
projects/ Makale projeleri (derleme çıktıları her projenin .syntex/ klasöründe)
```

## Yol haritası

1. ~~MVP: editör, derleme, PDF önizleme~~
2. Proje ve kaynakça yönetimi: yeni proje/dosya oluşturma, görsel yükleme, DOI'den BibTeX
3. Dergi dönüştürme: içerik ayrıştırma ve dergi şablonları (Elsevier, IEEE, Springer…)
4. AI özellikleri: yazım asistanı, hata düzeltme, dergi kurallarının denetimi
5. Cilalama: SyncTeX (PDF ↔ kaynak), masaüstü paketi
