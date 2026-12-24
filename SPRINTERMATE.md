# 🏃 Sprintermate — Proje Dokümantasyonu

> **AI destekli gerçek zamanlı Planning Poker, Retrospektif ve Sprint Analitik platformu.**
> Azure DevOps entegrasyonu ile Scrum takımlarının tahminleme, retrospektif ve sprint sağlığı süreçlerini akıllı hale getirir.

---

## 📑 İçindekiler

1. [Proje Özeti](#-proje-özeti)
2. [Projenin Amacı ve Çözdüğü Problem](#-projenin-amacı-ve-çözdüğü-problem)
3. [Kullanıcı Rolleri ve Giriş Akışı](#-kullanıcı-rolleri-ve-giriş-akışı)
4. [Uçtan Uca İş Akışı](#-uçtan-uca-iş-akışı)
5. [Ana Özellikler](#-ana-özellikler)
   - [Proje ve Sprint Yönetimi](#1-proje-ve-sprint-yönetimi)
   - [Planning Poker Odası](#2-planning-poker-odası-gerçek-zamanlı-oylama)
   - [🤖 AI Story Point Tahmini](#3--ai-story-point-tahmini)
   - [🤖 AI Puanlamayı Etkileyen Faktörler](#4--ai-puanlamayı-etkileyen-faktörler-detaylı)
   - [Retrospektif Board](#5-retrospektif-board)
   - [🤖 AI Retrospektif Analizi](#6--ai-retrospektif-analizi)
   - [Tahmin Metrikleri](#7-tahmin-metrikleri)
   - [Giriş ve Hesaplar (Microsoft Entra ID)](#8-giriş-ve-hesaplar-microsoft-entra-id)
6. [Azure DevOps Entegrasyonu](#-azure-devops-entegrasyonu)
7. [Teknik Mimari](#-teknik-mimari)
8. [Ortam Değişkenleri](#-ortam-değişkenleri)

---

## 🎯 Proje Özeti

**Sprintermate**, Scrum takımlarının günlük ihtiyaçlarını tek bir platformda karşılayan, üç ana modülden oluşan bir uygulamadır:

| Modül | Açıklama | AI Desteği |
|-------|----------|:----------:|
| **Planning Poker** | Gerçek zamanlı story point tahminleme odası | ✅ AI otomatik tahmin |
| **Retrospektif** | 3 sütunlu retro board (İyi Giden / Geliştirilecek / Fikirler) | ✅ AI trend analizi + aksiyon önerisi |
| **Tahmin Metrikleri** | Takımın poker puanları ile AI tahminlerinin karşılaştırması, ADO'dan dinamik filtrelerle | ✅ AI vs takım |

**Teknoloji:** Express + TypeScript + Socket.IO + SQLite (backend) · Next.js 14 + Tailwind CSS (frontend) · Electron 31 (masaüstü) · Docker (deployment)

**Dil Desteği:** Türkçe 🇹🇷 ve İngilizce 🇬🇧 (AI çıktıları dahil)

---

## 🧩 Projenin Amacı ve Çözdüğü Problem

### Problem

Scrum takımları sprint planlama toplantılarında story point tahminlemesi yaparken:

- **Subjektif tahminler** farklı deneyim seviyelerindeki geliştiriciler arasında tutarsızlık yaratır
- **Geçmiş verilerin unutulması** — önceki sprintlerde benzer işlere kaç puan verildiği hatırlanmaz
- **Retrospektifler verimsiz geçer** — aynı sorunlar tekrarlanır, aksiyonlar takip edilmez
- **Sprint sağlığı görünmez** — velocity düşüşleri, bottleneck'ler ancak sprint bittiğinde fark edilir
- **Dağıtık takımlar** fiziksel planning poker oynayamaz

### Çözüm

Sprintermate bu sorunları şu şekilde çözer:

1. **Gerçek zamanlı Planning Poker** — bağlantı linki paylaşarak herkes (misafirler dahil) katılabilir
2. **AI destekli tahmin** — her iş öğesi için AI, geçmiş sprint verilerini ve referans skorları kullanarak kalibrasyon destekli tahmin üretir
3. **Akıllı retrospektif** — AI önceki sprintlerdeki aksiyonlarla karşılaştırma yaparak trend analizi çıkarır
4. **Canlı metrikler** — Azure DevOps'tan çekilen verilerle sprint sağlığı anlık görüntülenir
5. **AI vs İnsan karşılaştırması** — zamanla AI tahminlerinin ekip tahminleriyle ne kadar örtüştüğü ölçülür

---

## 👥 Kullanıcı Rolleri ve Giriş Akışı

### Kayıtlı Kullanıcı

```
Email + Şifre → bcrypt hash (12 round) → JWT token (httpOnly cookie, 7 gün) → Dashboard
```

- Proje oluşturabilir, oda/retro açabilir, AI ayarlarını yapılandırabilir
- Sprint metriklerini görüntüleyebilir

### Misafir Kullanıcı

```
İsim gir (2-63 karakter) → Rastgele UUID atanır → Doğrudan odaya/retro'ya katıl
```

- Hesap gerektirmez — sadece oda kodunu ve ismini bilmesi yeterli
- Oy verebilir, retro'ya post-it ekleyebilir
- Moderatör tarafından "delegated moderator" yapılabilir

### Moderatör (Oda Sahibi)

- Odayı oluşturan kişi otomatik moderatör olur
- **Yetkileri:** İş öğesine navigate etme, oylamayı başlatma/açma, puanı Azure DevOps'a kaydetme, AI tahmini tetikleme, yorum ekleme
- Bir katılımcıya geçici moderatörlük verebilir (**delegated moderator**)

### Delegated Moderator

- Ana moderatör tarafından atanır, yine ana moderatör tarafından geri alınabilir
- Aynı moderatör yetkilerine sahiptir (puan kaydetme, reveal, AI tahmini vb.)
- Socket üzerinden `work:save_score` ile puan kaydedebilir

---

## 🔄 Uçtan Uca İş Akışı

### Akış 1: Planning Poker Seansı

```
┌─────────────────────────────────────────────────────────────────────┐
│                    PLANLAMA POKER AKIŞI                              │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  1. HAZIRLIK                                                        │
│  ┌──────────┐    ┌──────────────┐    ┌───────────────┐              │
│  │ Proje    │───▶│ ADO URL      │───▶│ PAT           │              │
│  │ Oluştur  │    │ Parse Et     │    │ Doğrula +     │              │
│  │          │    │ (org/proje/  │    │ Şifrele       │              │
│  │          │    │  team çıkar) │    │ (AES-256-GCM) │              │
│  └──────────┘    └──────────────┘    └───────┬───────┘              │
│                                              │                      │
│  2. ODA KURULUMU                             ▼                      │
│  ┌──────────┐    ┌──────────────┐    ┌───────────────┐              │
│  │ Sprint   │───▶│ Referans     │───▶│ Oda Oluştur   │              │
│  │ Seç      │    │ Skorları     │    │ (6 haneli     │              │
│  │ (ADO'dan │    │ Belirle      │    │  hex kod)     │              │
│  │  çekilir)│    │ (kalibrasyon)│    │               │              │
│  └──────────┘    └──────────────┘    └───────┬───────┘              │
│                                              │                      │
│  3. OYLAMA SEANSI                            ▼                      │
│  ┌──────────┐    ┌──────────────┐    ┌───────────────┐              │
│  │ Linki    │───▶│ Katılımcılar │───▶│ İş Öğesine    │              │
│  │ Paylaş   │    │ Katılır      │    │ Navigate Et   │              │
│  │          │    │ (Socket.IO)  │    │ (moderatör)   │              │
│  └──────────┘    └──────────────┘    └───────┬───────┘              │
│                                              │                      │
│                                              ▼                      │
│  ┌──────────┐    ┌──────────────┐    ┌───────────────┐              │
│  │ Puan     │◀──▶│ 🤖 AI Tahmin │    │ Oylamayı      │              │
│  │ Kaydet   │    │ (otomatik    │    │ Başlat        │              │
│  │ (ADO'ya) │    │  tetiklenir) │    │               │              │
│  └──────────┘    └──────────────┘    └───────┬───────┘              │
│       ▲                                      │                      │
│       │          ┌──────────────┐    ┌───────▼───────┐              │
│       │          │ İstatistik   │◀───│ Herkes Oy     │              │
│       └──────────│ Göster       │    │ Verir         │              │
│                  │ (ort/median/ │    │ (1-55, ?, ☕) │              │
│                  │  min/max)    │    └───────┬───────┘              │
│                  └──────────────┘            │                      │
│                         ▲            ┌──────▼────────┐              │
│                         └────────────│ Oyları Aç     │              │
│                                      │ (Reveal)      │              │
│                                      └───────────────┘              │
│                                                                     │
│  4. SONRAKI İŞ ÖĞESİ → 3. adıma dön                               │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Akış 2: Retrospektif Seansı

```
┌───────────────────────────────────────────────────────────────┐
│                   RETROSPEKTİF AKIŞI                          │
├───────────────────────────────────────────────────────────────┤
│                                                               │
│  ┌────────────┐   ┌──────────────┐   ┌────────────────────┐  │
│  │ Retro      │──▶│ Katılımcılar │──▶│ Post-it Yaz        │  │
│  │ Oluştur    │   │ Katılır      │   │ (3 sütun:          │  │
│  │ (başlık +  │   │ (kod ile)    │   │  ✓İyi / △Geliştir  │  │
│  │  süre)     │   │              │   │  / 💡Fikir)        │  │
│  └────────────┘   └──────────────┘   └─────────┬──────────┘  │
│                                                │              │
│                                                ▼              │
│  ┌────────────┐   ┌──────────────┐   ┌────────────────────┐  │
│  │ Aksiyonları│◀──│ 🤖 AI Analiz │◀──│ Oylama             │  │
│  │ Kabul Et / │   │ (trend +     │   │ (👍/👎 her item'a) │  │
│  │ Reddet     │   │  aksiyon     │   │                    │  │
│  │ + Manuel   │   │  önerisi)    │   │                    │  │
│  │   Ekle     │   │              │   │                    │  │
│  └─────┬──────┘   └──────────────┘   └────────────────────┘  │
│        │                                                      │
│        ▼                                                      │
│  ┌────────────────────────────────────┐                       │
│  │ Retro Kapanır → Aksiyonlar Kaydedilir                     │
│  │ (Bir sonraki retro'da trend analizi için kullanılır)       │
│  └────────────────────────────────────┘                       │
│                                                               │
└───────────────────────────────────────────────────────────────┘
```

---

## 🛠 Ana Özellikler

### 1. Proje ve Sprint Yönetimi

| Özellik | Açıklama |
|---------|----------|
| **ADO URL Parse** | Azure DevOps board URL'sinden organizasyon, proje, takım ve sprint bilgilerini otomatik çıkarır. Hem `dev.azure.com` hem `*.visualstudio.com` formatını destekler |
| **PAT Yönetimi** | Personal Access Token AES-256-GCM ile şifrelenerek veritabanında saklanır. Hiçbir zaman düz metin olarak tutulmaz |
| **PAT Doğrulama** | Token'ın geçerliliği ADO profil endpoint'i üzerinden anlık kontrol edilir |
| **Sprint Önbellekleme** | İlk çekmede ADO'dan alınan sprintler veritabanına kaydedilir — sonraki isteklerde hızlı erişim |
| **Referans Skorlar** | Proje bazında "kalibrasyon çıpaları" tanımlama (ör. "Basit bug fix → 2 puan", "API entegrasyonu → 13 puan"). AI tahminlerini kalibre etmek için kullanılır |

### 2. Planning Poker Odası (Gerçek Zamanlı Oylama)

**Oda Oluşturma:**
- 6 haneli benzersiz hex kod üretilir (ör. `3F2A5B`)
- Proje + Sprint seçimi zorunlu
- Oda linki paylaşılarak herkes katılabilir

**Oylama Mekaniği:**

| Değer | Anlamı |
|-------|--------|
| `1, 2, 3, 5, 8, 13, 21, 34, 55` | Fibonacci ölçeğinde story point |
| `?` (SCORE_UNDECIDED = -1) | Kararsız — yeterli bilgi yok |
| `☕` (SCORE_COFFEE = -2) | Kahve molası — bu iş öğesiyle ilgilenmiyorum |

**Gerçek Zamanlı Socket.IO Olayları:**

| Olay | Tetikleyen | Açıklama |
|------|-----------|----------|
| `room:join` | Herkes | Odaya katılım. Eski socket bağlantıları temizlenir, mevcut AI tahminleri yüklenir |
| `session:navigate` | Moderatör | Tüm katılımcıları bir iş öğesine yönlendirir. Oylar sıfırlanır, kahve molaları korunur |
| `session:start_scoring` | Moderatör | Oylama turu başlar. Kahve molası oyları geri yüklenir, kaydedilmiş AI tahmini yüklenir |
| `vote:cast` | Herkes | Oy verilir. Açılmamışsa sadece "oy verdi" görünür, puan gizli kalır |
| `vote:reveal` | Moderatör | Tüm oylar açılır. İstatistikler hesaplanır. **Moderatör AI tahminini hemen görür** |
| `vote:revealed` | Sistem | Tüm katılımcılara oylar + istatistikler + AI tahmini broadcast edilir |
| `round:reset` | Moderatör | Aynı iş öğesinde kalarak oyları sıfırlar |
| `session:reset` | Moderatör | İş öğesi listesine geri döner |
| `work:save_score` | Moderatör | Story point'i Azure DevOps'a kaydeder + `WorkItemScoreRecord` oluşturur |

**İstatistik Hesaplamaları (Reveal sonrası):**
- **Ortalama** (average) — ?, ☕ hariç
- **Medyan** (median)
- **Minimum** ve **Maksimum**
- **Oy dağılım çubuğu** — her Fibonacci değerine kaç kişi oy verdiğinin histogramı

**Ek Özellikler:**
- Moderatör devri (grant/revoke)
- ADO'ya yorum ekleme
- İlerleme çubuğu (tamamlanan iş öğeleri yüzdesi)
- Çoklu sekme/yeniden bağlanma desteği (stale socket eviction)

---

### 3. 🤖 AI Story Point Tahmini

Sprintermate'in en güçlü özelliği, her iş öğesi için **bağlam-duyarlı, kalibrasyon destekli** AI tahminleri üretmesidir.

#### Desteklenen AI Sağlayıcıları

| Sağlayıcı | Tür | API Key Gerekli | Model | Notlar |
|-----------|-----|:----------------:|-------|--------|
| **GitHub Copilot** | CLI | ❌ | gpt-4.1 | `copilot` komutu PATH'te olmalı |
| **Claude** | CLI | ❌ | — | `claude --print` ile çalışır |
| **Codex** | CLI | ❌ | — | stdin üzerinden prompt alır |
| **Gemini** | API | ✅ | gemini-2.5-flash-lite (prod) / gemini-flash-latest (dev) | **Production'da zorunlu sağlayıcı** |
| **ChatGPT** | API | ✅ | gpt-4o-mini | OpenAI SDK kullanır |

> **Not:** Production ortamında otomatik olarak Gemini kullanılır (`GEMINI_API_KEY` env var). Development'ta her kullanıcı kendi sağlayıcısını seçebilir.

#### Tahmin Akışı (Tekli)

```
1. Kullanıcı "Start Scoring" butonuna basar
         │
         ▼
2. Work item kilitlenir (estimatingLock Map — çift tahmin önleme)
         │
         ▼
3. Bağlam yüklenir:
   ├── Referans skorlar (proje bazlı kalibrasyon örnekleri)
   ├── Önceki sprint iş öğeleri (son 5-10 sprint, sadece puanlı olanlar)
   └── İş öğesi detayları (başlık, tip, durum, açıklama, kabul kriterleri)
         │
         ▼
4. buildEstimationPrompt() ile prompt oluşturulur
         │
         ▼
5. callAI(provider, apiKey, prompt) ile AI çağrılır
         │
         ▼
6. extractJSON(raw) ile yanıt parse edilir
   ├── Markdown code fence temizleme
   ├── Alternatif key isimleri (story-point, story_point, storyPoint)
   ├── Fibonacci doğrulama (pozitif ve geçerli Fibonacci sayısı)
   └── similar-items filtresi (benzerlik ≥ %70)
         │
         ▼
7. WorkItemAIEstimate tablosuna upsert (atomic UPDATE → INSERT)
         │
         ▼
8. Kilit kaldırılır, sonuç frontend'e döner
   ├── Moderatör: Hemen görür
   └── Diğer katılımcılar: vote:revealed sonrası görür
```

#### Toplu Tahmin Akışı (Estimate All)

```
1. POST /api/ai/estimate-all → Hemen cevap: { queued: N, skipped: M }
         │
         ▼
2. Arka planda asenkron işlem başlar:
   ├── Tüm sprint iş öğeleri ADO'dan çekilir
   ├── Zaten tahmin edilmiş ve kilitli olanlar atlanır
   ├── Referans skorlar + önceki sprint bağlamı BİR KERE yüklenir
   └── 3'lü paralel batch'ler halinde işlenir
         │
     Her item için:
         ├── ai:estimate_start (Socket.IO) → UI'da "tahmin ediliyor" göstergesi
         ├── Prompt oluştur → AI çağır → Parse et → Kaydet
         ├── ai:estimate_complete (Socket.IO) → UI güncellenir
         └── Hata durumunda: ai:estimate_error
         │
         ▼
3. ai:estimate_all_complete → Tüm tahminler tamamlandı
4. İptal: POST /api/ai/estimate-all/cancel ile durdurulabilir
```

#### AI Yanıt Formatı

```json
{
  "story-point": 8,
  "confidence": "high",
  "analysis": "Bu iş öğesi mevcut ödeme API'sine yeni bir ödeme yöntemi 
               entegrasyonu gerektiriyor. Veritabanı şema değişikliği, 
               3. parti API entegrasyonu ve kapsamlı test ihtiyacı göz 
               önüne alındığında orta-yüksek karmaşıklıkta. Önceki 
               sprintteki benzer API entegrasyonu 13 puan almış ancak 
               bu daha dar kapsamlı.",
  "similar-items": [
    {
      "url": "https://dev.azure.com/org/project/_workitems/edit/1234",
      "title": "Payment Gateway API Integration",
      "storyPoints": 13,
      "similarity": 85
    },
    {
      "url": "https://dev.azure.com/org/project/_workitems/edit/1189",
      "title": "Stripe Webhook Handler",
      "storyPoints": 5,
      "similarity": 72
    }
  ]
}
```

**Güven Seviyeleri:**
- 🟢 **high** — AI çok emin (güçlü referans eşleşmesi ve net gereksinimler)
- 🟡 **medium** — Makul güven (bazı belirsizlikler var)
- 🔴 **low** — Belirsiz (eksik bilgi, belirsiz kapsam)

---

### 4. 🤖 AI Puanlamayı Etkileyen Faktörler (Detaylı)

AI'ın story point tahmini üretirken değerlendirdiği faktörler, prompt'un yapısından ve talimatlarından kaynaklanır. İşte **tüm faktörler** ve nasıl kullanıldıkları:

#### Faktör 1: Referans Skorlar (Kalibrasyon Çıpaları) ⚓

```
## Reference Work Items (calibration anchors)
- "Login sayfası tasarımı" — Basit UI değişikliği → 2 story points
- "Ödeme API entegrasyonu" — 3. parti entegrasyon + DB şema → 13 story points
- "Performans optimizasyonu" — Profiling + cache → 8 story points
```

**Nasıl çalışır:**
- Ekip, proje oluşturulurken veya oda açılırken **örnek iş öğeleri + puanlar** tanımlar
- Bu örnekler AI'a "bu takımda 5 puan şu büyüklükteki işe denk gelir" bilgisini verir
- **En kritik faktör** — AI tahminlerini takımın puanlama kültürüne kalibre eder
- Puanlarına göre sıralı olarak prompt'a eklenir

> 💡 **İpucu:** Ne kadar çeşitli ve doğru referans skor girerseniz, AI tahminleri o kadar tutarlı olur.

#### Faktör 2: Önceki Sprint İş Öğeleri (Tarihsel Bağlam) 📊

```
## Previous Sprint Work Items (for context)
- "Implement payment API" → 13 story points
  URL: https://dev.azure.com/...
  Description: REST API endpoint for payment processing...
```

**Nasıl çalışır:**
- Son 5-10 sprintten, **sadece story point'i olan** iş öğeleri alınır
- Her birinin başlığı, puanı, açıklaması (ilk 300 karakter) ve ADO URL'si verilir
- AI bu öğeleri **benzerlik karşılaştırması** için kullanır
- Yanıtta `similar-items` olarak en benzer 5 öğeyi (benzerlik ≥ %70) listeler

#### Faktör 3: İş Öğesi Tipi (Work Item Type) 🏷️

```
Type: Bug / Feature / Task / User Story / Epic
```

**Etkisi:**
- **Bug** genellikle daha düşük puan alır (tanımlı sorun, dar kapsam)
- **Feature/Epic** genellikle daha yüksek puan alır (geniş kapsam, belirsizlik)
- **Task** genellikle teknik ve spesifiktir
- AI, tip bilgisini karmaşıklık değerlendirmesinde ağırlık faktörü olarak kullanır

#### Faktör 4: Açıklama (Description) 📝

```
Description: [HTML temizlenmiş, ilk 800 karakter]
```

**Etkisi:**
- En detaylı bağlam kaynağı — ne yapılacağını anlatır
- HTML etiketleri `stripHtml()` ile temizlenir (`<div>`, `&nbsp;`, `&amp;` vb.)
- **800 karakter sınırı** — token ekonomisi için optimize edilmiş
- Açıklama yoksa `"No description"` gönderilir → AI güven seviyesini düşürür
- **Detaylı açıklama = daha yüksek güven (confidence)**

#### Faktör 5: Kabul Kriterleri (Acceptance Criteria) ✅

```
Acceptance Criteria: [HTML temizlenmiş, ilk 800 karakter]
```

**Etkisi:**
- "Bitti" tanımını belirler — test senaryolarını, edge case'leri, entegrasyon noktalarını gösterir
- Çok maddelik kabul kriterleri → daha yüksek puan (daha fazla iş)
- Kabul kriterleri yoksa prompt'a eklenmez → AI belirsizlik nedeniyle güveni düşürür
- **Kapsam büyüklüğünün en net göstergesi**

#### Faktör 6: Karmaşıklık Analizi (AI Talimatları) 🧠

AI'a verilen analiz talimatları:

```
Analyze complexity, scope, affected services, DB changes, 
testing needs, and similarities to past items.
```

AI bu talimatla açıklama ve kabul kriterlerinden şunları çıkarır:

| Alt Faktör | Yüksek Puan Etkisi | Düşük Puan Etkisi |
|-----------|-------------------|-------------------|
| **Karmaşıklık** | Çoklu servisler, karmaşık iş mantığı | Tek bir değişiklik |
| **Kapsam** | Geniş etki alanı, çok sayıda dosya | İzole değişiklik |
| **Etkilenen servisler** | Frontend + Backend + DB | Sadece UI |
| **DB değişiklikleri** | Şema migration, yeni tablolar | Değişiklik yok |
| **Test ihtiyaçları** | Entegrasyon + e2e + edge case | Basit unit test |
| **Benzerlik** | Önceki yüksek puanlı itemlara benzer | Önceki düşük puanlı itemlara benzer |

#### Faktör 7: Dil / Lokalizasyon 🌍

```
Write all text fields in Turkish.  // veya English
```

- `locale` parametresine göre AI analiz metnini Türkçe veya İngilizce yazar
- Fibonacci sayıları evrenseldir — dil puanlamayı etkilemez
- Ancak **analiz kalitesi** genellikle İngilizce'de daha iyi olur (modellerin eğitim verisi)

#### Faktörler Arası Etkileşim Özeti

```
                    ┌──────────────────┐
                    │   FİNAL TAHMİN   │
                    │  (Fibonacci SP)  │
                    └────────▲─────────┘
                             │
              ┌──────────────┼──────────────┐
              │              │              │
     ┌────────▼──────┐ ┌────▼─────┐ ┌──────▼───────┐
     │  Referans     │ │ Önceki   │ │ İş Öğesi     │
     │  Skorlar      │ │ Sprint   │ │ Detayları    │
     │  (kalibrasyon)│ │ Öğeleri  │ │              │
     │               │ │(benzerlik│ │  ┌─────────┐ │
     │ "Bu takımda   │ │ analizi) │ │  │ Tip     │ │
     │  5 puan =     │ │          │ │  │ Açıklama│ │
     │  bu kadar iş" │ │          │ │  │ Kabul K.│ │
     │               │ │          │ │  │ Durum   │ │
     └───────────────┘ └──────────┘ │  └─────────┘ │
                                    └──────────────┘
```

**Ağırlık sırası (gözlemlenen davranış):**
1. 🥇 **Referans skorlar** — en güçlü kalibrasyon etkisi
2. 🥈 **Önceki sprint benzerliği** — benzer iş = benzer puan
3. 🥉 **Kabul kriterleri + Açıklama** — kapsam büyüklüğü
4. 🏅 **İş öğesi tipi** — genel karmaşıklık sinyali

---

### 5. Retrospektif Board

**3 Sütunlu Kanban Tarzı Board:**

| Sütun | Emoji | Amaç |
|-------|:-----:|-------|
| **What Went Well** | ✓ | Sprintte iyi giden şeyler |
| **What Could Be Improved** | △ | Geliştirilmesi gereken alanlar |
| **Ideas** | 💡 | Gelecek sprint için fikirler |

**Özellikler:**
- **Gerçek zamanlı** — herkes anlık olarak eklenen post-it'leri görür (Socket.IO)
- **Oylama** — her item'a 👍 (beğen) veya 👎 (beğenme) verilebilir (kişi başına 1 oy)
- **Zamanlayıcı** — moderatör ayarlanabilir süre başlatabilir/duraklatabilir (15/20/30/45/60 dk)
- **Katılımcı listesi** — çevrimiçi kullanıcılar görünür
- **Tema desteği** — karanlık/aydınlık mod
- **Silme** — yazar veya moderatör kendi item'ını silebilir
- **Misafir desteği** — hesapsız katılım

---

### 6. 🤖 AI Retrospektif Analizi

Moderatör "AI Analiz" butonuna bastığında tetiklenir. Takımın yazdığı tüm post-it'leri ve önceki sprint aksiyonlarını analiz eder.

#### AI'ın Karakteri

> *"Takımı gerçekten önemseyen, sıcak, cesaretlendirici ve zaman zaman esprili bir Agile koç"*

#### Prompt'a Giren Veriler

1. **Bu Sprintin Post-it'leri** — 3 kategoriye ayrılmış
2. **Önceki Sprintlerin Aksiyonları** — ekibin daha önce taahhüt ettiği aksiyon maddeleri

#### AI Çıktısı

| Alan | Açıklama |
|------|----------|
| **summary** | 2-3 eğlenceli, akılda kalıcı cümle — sprintin hikayesini anlatır |
| **trend_analysis** | Önceki aksiyonlarla karşılaştırma: ✅ İyileşen · 🔁 Tekrarlayan · 🆕 Yeni sorunlar |
| **actions** | 3-7 somut, spesifik aksiyon önerisi — NE yapılacak ve NASIL yapılacak |

#### Trend Analizi Detayı

```
✅ İYİLEŞEN: "Kod review süresi azaltılsın" aksiyonu işe yaramış —
   bu sprint "hızlı review'lar" iyi giden olarak belirtilmiş.

🔁 TEKRARLAYAN: "Eksik test coverage" hâlâ geliştirilecek sütununda —
   3. sprint üst üste aynı sorun.

🆕 YENİ: "Deployment pipeline yavaşlığı" ilk kez ortaya çıkmış.
```

#### Aksiyon Yönetimi

1. AI önerileri listelenir
2. Moderatör her öneriye ✅ kabul veya ❌ red işareti koyar
3. Manuel aksiyon da eklenebilir
4. "Kaydet" → retro kapanır, aksiyonlar saklanır
5. Bu aksiyonlar **bir sonraki retro'da** trend analizi için kullanılır

---

### 7. Tahmin Metrikleri

Proje kartındaki **Metrikler** butonu açar. Ekran kısa ve sonuç odaklıdır: bir özet cümle, dört sayı (ortalama SP/madde, madde, toplam SP, medyan), puan dağılımı, sprint sprint ortalama SP trendi ve tipe göre tablo. Madde listesi (CSV ile) kapalı gelir.

**Board verisi:** Seçilen board'ların (kullanıcının projeleri) takım alanlarındaki, seçilen sprintlerde olan ve story point'i olan tüm maddeler Azure DevOps'tan WIQL ile çekilir; poker'de puanlanmamış olsalar da sayılır. Removed durumundaki maddeler sayılmaz. Aynı ADO maddesi iki board'da varsa bir kez sayılır. Cevaplar sunucuda 5 dakika önbelleklenir; **Yenile** önbelleği atlar.

**Filtreler:**

| Filtre | Değerler |
|--------|----------|
| Board | Kullanıcının bir veya birden fazla projesi |
| Sprint | Takımın Azure DevOps sprintleri, yeniden eskiye; her birinin yanında başlangıç–bitiş tarihi, devam eden sprintte "şu an". Varsayılan: başlamış son 3 sprint. En fazla 60 sprint |
| Tip / Durum | Projenin ADO süreç şablonundaki tipler ve durumlar |

**Karşılaştır:** A ve B için ayrı board ve sprintler seçilir. B seçilmezse A'dan hemen önceki, A kadar sprint alınır (A: 128–130 ise B: 125–127). Böylece iki sprint grubu ya da iki board karşılaştırılır. Sayıların altında B değeri ve farkı, dağılımda her tarafın madde yüzdesi gösterilir.

**AI ve takım karşılaştırması** tıklanınca açılır (çoğu board maddesi poker'de puanlanmadığı için ayrı tutulur). Sprintermate'te puanlanan maddelerde takım ortalaması, AI ortalaması, ortalama sapma, birebir uyum ve puan dağılımını gösterir; aynı sprintleri, filtreleri ve (karşılaştırmada) A veya B tarafını izler.

#### Takım verisinin paylaşımı

Aynı ADO takımı için farklı kişiler poker oynatabilir. Bir projenin metrikleri, aynı takıma bağlı tüm projelerin kayıtlarını birleştirir:

- Aynı takım sayılır: ADO takım GUID'leri aynıysa ya da organizasyon/proje/takım adları (büyük-küçük harf farkı gözetmeden) aynıysa. Eşleşme zincirlenir.
- Bakan kişinin kendi PAT'i takıma erişebiliyorsa paylaşılan veri gösterilir; PAT yoksa ya da ADO reddederse yalnızca kendi projesinin kayıtları görünür.
- Bir iş öğesi birden fazla kez puanlandıysa (ör. aynı sprintte iki kişi) yalnızca en son puan sayılır.
- Proje silinince kayıtları ve AI tahminleri aynı takımın doğrulanmış en eski projesine devredilir; devir başarısız olursa proje silinmez.

#### Yönetici görünümü

Metrikler ekranının altında, A tarafının board ve sprintleri için yöneticiye dönük bir özet. Tip ve durum filtreleri bu bölüme uygulanmaz. Bir madde, ADO süreç şablonunda **Completed** kategorisindeki bir durumdaysa biter (şablon okunamazsa ClosedDate doluysa). Bitiş tarihi bugünden önceki sprint "biten" sayılır; süren sprint ortalamalara katılmaz.

| Bölüm | Ne gösterir |
|-------|-------------|
| Sağlık kartları | **Tahmin edilebilirlik** (sprint hızının değişkenlik katsayısı; ≤%15 iyi, ≤%30 dikkat), **Son gün yığılması** (sprintin son 2 iş gününde kapanan iş payı; ≤%35 iyi, ≤%50 dikkat), **AI–takım uyumu** (poker puanı AI ile birebir aynı olan madde payı; ≥%60 iyi, ≥%40 dikkat). Durum her zaman simge ve yazıyla gösterilir. |
| AI yönetici notu | Seçili sprintlerin rakamlarından 3 maddelik not (hız, en büyük risk, bir öneri). Kopyalanabilir ya da e-postayla gönderilebilir. AI sağlayıcısı gerekir: üretimde ortam değişkenleri, yoksa kullanıcının AI ayarları. AI'a board ve sprint adları, tarihleri ve hesaplanmış rakamlar gider; madde başlıkları gitmez. |
| Hız ve tahmin | Sprint başına biten SP, ortalama çizgisi ve en az 3 biten sprintle Monte Carlo tahmini (4000 deneme; sonraki 3 sprintte %80 olasılıkla biten SP aralığı). Altında açık backlog (SP'si olan, bitmemiş maddeler) ve bu hızla kaç sprintte/hangi ayda biteceği. |
| Kapanış günü | Biten işlerin sprintin hangi iş gününde kapandığı; son 2 gün vurgulu. |
| Puan ve süre | Her SP değeri için Active→Closed süresi (ortadaki %50 ve medyan, en az 3 madde) ve işlerin %85'inin bittiği gün. Farklı puanlar benzer sürüyorsa not düşülür. |
| Sprint karnesi | Sprint başına biten SP, madde, ortalama SP, kalan SP, son 2 gün payı, AI uyumu; CSV indirilebilir. |
| Sprint özeti | Toplam biten iş, en verimli sprint, AI'ın en iyi tuttuğu tip, en uzun süren iş. |

Sprint başındaki taahhüt, sprint içinde eklenen ve sonraki sprinte taşınan SP için PAT'e Azure DevOps **Analytics (Read)** yetkisi gerekir; bu sürümde yoktur.

Uç noktalar: `GET /api/metrics/projects/:id/backlog` (açık backlog SP toplamı, 5 dakika önbellek; `?refresh=1` atlar) ve `POST /api/metrics/projects/:id/brief` (AI notu; `{locale, facts}` gövdesi, facts en fazla 8000 karakter).

---

### 8. Giriş ve Hesaplar (Microsoft Entra ID)

`AUTH_MICROSOFT_ENTRA_ID_*` değişkenleri tanımlıysa giriş sayfasında **Microsoft ile giriş yap** çıkar (OIDC authorization code + PKCE, tek tenant). Odalara katılan misafirler eskisi gibi girişsiz katılır.

Entra'da kendi redirect URI'si olmayan sunucu (ör. dt) **DGen üzerinden** girer: yalnızca `DGEN_SSO_URL` tanımlanır. Buton kullanıcıyı DGen'e gönderir; DGen Microsoft ile girişi yapar ve 2 dakika geçerli, tek kullanımlık, kendi anahtarıyla imzalı bir token'la geri yollar. Token DGen'in `/api/auth/jwks` anahtarlarıyla doğrulanır; kullanıcı Entra kimliğiyle (oid) eşleşir. DGen'de Microsoft hesabı bağlı olmayan kullanıcı giremez. Sunucu DGen'e erişemiyorsa anahtarlar `DGEN_SSO_JWKS` ile verilir.

- İlk Microsoft girişinde aynı e-postalı mevcut hesap varsa ona bağlanır; projeler ve geçmiş poker oyunları korunur.
- E-postası farklı eski bir hesap varsa **Projeler → Eski hesabımı bağla** ile e-posta/şifresi girilerek projeleri, odaları, retroları ve AI ayarları Microsoft hesabına taşınır. Eski hesapla artık şifreyle girilemez.
- Entra açıkken yeni e-posta/şifre kaydı kapanır (`AUTH_PASSWORD_SIGNUP` ile değiştirilebilir); mevcut şifreli hesaplar giriş yapmaya devam eder.
- Projenin **görünen adı** (ör. "dev azure", "dtalm azure") düzenlenebilir; ADO çağrıları proje adını kullanmaya devam eder.
- **Azure PAT** kullanıcı başına tektir. Panel açılınca kontrol edilir; yoksa ya da Azure DevOps kabul etmiyorsa (süresi dolmuş, iptal edilmiş) PAT istenir. Kaydedilen PAT, Azure DevOps'ta kullanıcının boardlarında (en fazla 10) denenir; hiçbiri kabul etmezse denenen organizasyon/proje adları gösterilir. Kabul edilen PAT kullanıcının tüm projelerine yazılır; yeni projeler de onu kullanır. Eski projelerde PAT varsa ilk açılışta en yenisi kullanıcının PAT'i olur.

---

## 🔗 Azure DevOps Entegrasyonu

### Desteklenen URL Formatları

```
https://dev.azure.com/{org}/{project}/_sprints/...
https://{org}.visualstudio.com/{project}/_sprints/...
https://dev.azure.com/{org}/{project}/_boards/...
```

### API İşlemleri

| İşlem | Amaç |
|-------|-------|
| **PAT Doğrulama** | `GET /_apis/profile/profiles/me` → token geçerli mi? |
| **Sprint Listeleme** | `GET /{project}/{team}/_apis/work/teamsettings/iterations` |
| **İş Öğesi Çekme** | 2 adımlı: ID listesi çekme → batch detay çekme (200'er) |
| **Detay Çekme** | Başlık, tip, durum, açıklama, kabul kriterleri, atanan kişi, story point |
| **Story Point Güncelleme** | `PATCH /_apis/wit/workitems/{id}` (JSON-Patch) |
| **Yorum Ekleme** | `POST /_apis/wit/workitems/{id}/comments` |
| **Revizyon Geçmişi** | `GET /_apis/wit/workitems/{id}/revisions` (max 50, metrikler için) |

### Güvenlik

- **PAT Şifreleme:** AES-256-GCM ile şifrelenir, sadece kullanım anında çözülür
- **Görsel Proxy:** ADO'daki görseller `/api/rooms/{code}/ado-image-proxy?url=...` üzerinden sunulur (PAT ile authenticated, 24 saat cache)
- **HTML Sanitizasyonu:** ADO'dan gelen zengin metin içeriğindeki inline stil'ler (renk, font vb.) temizlenir — karanlık tema uyumluluğu için

---

## 🏗 Teknik Mimari

### Katmanlar

```
┌─────────────────────────────────────────────────────────────────────┐
│                          İSTEMCİLER                                 │
│  ┌──────────┐  ┌───────────────┐  ┌────────────────┐               │
│  │ Tarayıcı │  │ Electron App  │  │ Mobil Tarayıcı │               │
│  └─────┬────┘  └───────┬───────┘  └───────┬────────┘               │
│        │               │                  │                         │
├────────┼───────────────┼──────────────────┼─────────────────────────┤
│        ▼               ▼                  ▼                         │
│  ┌─────────────────────────────────────────────┐                    │
│  │              nginx / proxy (:80)             │  ← Docker/Prod    │
│  └──────┬────────────────────────┬──────────────┘                    │
│         │                        │                                  │
│    ┌────▼─────┐           ┌──────▼──────┐                           │
│    │ Frontend │           │   Backend   │                           │
│    │ Next.js  │           │  Express +  │                           │
│    │  (:3000) │           │ Socket.IO   │                           │
│    │          │           │  (:4000)    │                           │
│    └──────────┘           └──────┬──────┘                           │
│                                  │                                  │
│                           ┌──────▼──────┐                           │
│                           │   SQLite    │                           │
│                           │  (Sequelize)│                           │
│                           └──────┬──────┘                           │
│                                  │                                  │
│                           ┌──────▼──────┐                           │
│                           │ Azure DevOps│                           │
│                           │  REST API   │                           │
│                           └─────────────┘                           │
│                                                                     │
│  AI Sağlayıcıları:                                                  │
│  ┌────────┐ ┌────────┐ ┌───────┐ ┌────────┐ ┌─────────┐           │
│  │ Gemini │ │ChatGPT │ │Claude │ │Copilot │ │  Codex  │           │
│  │  API   │ │  API   │ │  CLI  │ │  CLI   │ │   CLI   │           │
│  └────────┘ └────────┘ └───────┘ └────────┘ └─────────┘           │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Veritabanı Modelleri

| Model | Amaç | Anahtar Alanlar |
|-------|-------|----------------|
| **User** | Kayıtlı kullanıcı | email, password_hash, display_name |
| **Project** | ADO proje bağlantısı | organization, name, team, encrypted_pat |
| **Sprint** | Önbelleğe alınmış sprint | ado_sprint_id, name, start_date, finish_date |
| **Room** | Planning poker odası | code (6-hex), project_id, sprint_id, moderator_id |
| **ReferenceScore** | AI kalibrasyon örneği | title, description, story_points, project_id |
| **UserAISettings** | Kullanıcı AI tercihi | provider, encrypted_api_key |
| **WorkItemAIEstimate** | AI tahmin sonucu | story_point, confidence, analysis, similar_items |
| **WorkItemScoreRecord** | AI vs kullanıcı karşılaştırma | ai_score, user_avg_score, sprint_id |
| **RetroSession** | Retrospektif oturumu | code, title, status, duration_minutes, theme |
| **RetroItem** | Retro post-it | category, content, author_name, votes |
| **RetroAction** | Retro aksiyon maddesi | content, ai_suggested, is_accepted |

### İstek Akışı

| Ortam | Akış |
|-------|------|
| **Docker/Production** | Tarayıcı → nginx (:80) → backend (:4000) veya frontend (:3000) |
| **Development** | Frontend Next.js rewrites `/api/*` ve `/socket.io/*` → `http://localhost:4000` |
| **Electron** | `proxy.ts` → `/api` + `/socket.io` isteklerini backend child process'e yönlendirir |

---

## 🔐 Ortam Değişkenleri

| Değişken | Açıklama | Zorunlu |
|----------|----------|:-------:|
| `JWT_SECRET` | Express-session imzalama anahtarı | ✅ |
| `ENCRYPTION_KEY` | PAT/API key şifreleme anahtarı (AES-256-GCM) | ✅ |
| `FRONTEND_URL` | İzin verilen CORS origin'leri (virgülle ayrılmış) | ✅ |
| `AUTH_MICROSOFT_ENTRA_ID_ID` / `_SECRET` / `_ISSUER` | Microsoft girişi: uygulama (client) ID, secret, `https://login.microsoftonline.com/<tenant-guid>/v2.0` | 🔶 Entra |
| `AUTH_URL` | Uygulamanın genel adresi; redirect URI `<AUTH_URL>/api/auth/microsoft/callback` (varsayılan: ilk `FRONTEND_URL`) | ❌ |
| `AUTH_ALLOWED_EMAIL_DOMAINS` | Microsoft ile girebilecek e-posta alan adları (virgülle) | ❌ |
| `AUTH_PASSWORD_SIGNUP` | `true`/`false`: yeni şifreli kayıt (varsayılan: Entra yoksa açık, varsa kapalı) | ❌ |
| `DGEN_SSO_URL` | DGen üzerinden Microsoft girişi: DGen'in genel adresi (`AUTH_URL`) | 🔶 DGen |
| `DGEN_SSO_JWKS` | DGen'e erişilemiyorsa DGen'in `/api/auth/jwks` çıktısı | ❌ |
| `NEXT_PUBLIC_BACKEND_URL` | Frontend→Backend base URL | ✅ |
| `GEMINI_API_KEY` | Production'da AI için Gemini API anahtarı | 🔶 Prod |
| `NGROK_AUTHTOKEN` | Electron public URL tüneli | 🔶 Electron |
| `PORT` | Backend portu (varsayılan: 4000) | ❌ |
| `DB_PATH` | SQLite dosya yolu (varsayılan: `data/sprintermate.db`) | ❌ |

---

## 📊 Özellik Özet Tablosu

| Özellik | AI Destekli | Gerçek Zamanlı | Misafir Erişimi | ADO Entegrasyonu |
|---------|:-----------:|:--------------:|:---------------:|:----------------:|
| Kayıt / Giriş (şifre veya Microsoft Entra) | ❌ | ❌ | — | ❌ |
| Proje Yönetimi | ❌ | ❌ | ❌ | ✅ |
| Planning Poker | ✅ | ✅ | ✅ | ✅ |
| Story Point Tahmini | ✅ | ✅ (toplu) | 🔶 (delegated mod) | ✅ |
| Puan Kaydetme | ❌ | ✅ | 🔶 (delegated mod) | ✅ |
| Retrospektif Board | ✅ | ✅ | ✅ | ❌ |
| Retro Trend Analizi | ✅ | ❌ | ❌ | ❌ |
| Tahmin Metrikleri (AI vs takım, takım bazında paylaşımlı) | ✅ | ❌ | ❌ | ✅ |
| Çoklu Dil (TR/EN) | ✅ | ✅ | ✅ | — |

---

> **Sprintermate** — Scrum toplantılarınızı AI ile güçlendirin, veri-odaklı kararlar alın. 🚀
