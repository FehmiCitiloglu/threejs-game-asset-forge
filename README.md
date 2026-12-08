# Three.js Game Asset Forge (Antigravity + Blender-Style Studio)

Antigravity ile kod tabanlı prosedürel 3D oyun modelleri geliştirmek, geliştirilen modelleri ortografik/4'lü görünümlerde incelemek ve gerektiğinde **Blender benzeri araçlarla (Outliner, 3D Gizmo, Kitbash, Keyframe Timeline, Canlı VFX)** insan müdahalesi yapıp **Unity** veya **Unreal Engine 5** için dışa aktarmak üzere kurgulanmış 3D Asset Stüdyosu.

## Hızlı Başlangıç

```bash
# 3D Asset Studio'yu başlatır (http://localhost:5173)
npm run dev

# Kayıtlı tüm assetleri (+ kaydedilmiş insan müdahalelerini) Unity ve Unreal için dışa aktarır
npm run export:all

# Doğrudan açık bir Unity veya Unreal projesinin klasörüne çıktı alır
npm run export -- --target unreal --out ../MyUnrealGame/Content/Imports
npm run export -- --target unity --asset plasma-blade --out ../MyUnityGame/Assets/Models

# Geometri, UV, ölçek ve PBR materyal uyumluluğunu doğrular
npm run validate
```

---

## Blender Tarzı İnsan Müdahalesi & Kısayollar

Studio içinde Antigravity'nin ürettiği herhangi bir modelin alt parçalarına doğrudan müdahale edebilirsiniz:

| Kısayol / Araç | İşlev |
| --- | --- |
| **Sol Tık (3D veya Outliner)** | Alt parça (`Mesh`, `Group`) veya `SOCKET_*` seçimi |
| **`G` veya `W`** | **Move (Taşıma)** gizmosu |
| **`R` veya `E`** | **Rotate (Döndürme)** gizmosu |
| **`S` veya `T`** | **Scale (Ölçekleme)** gizmosu |
| **`Q`** | Sadece seçim modu (gizmoyu gizler) |
| **`I`** | Seçili parçaya aktif zaman çizelgesi (Timeline) karesinde **Keyframe** ekler |
| **`Space`** | Animasyonu Oynat / Duraklat |
| **`1` / `3` / `7`** | **Front (+Z)** / **Right (+X)** / **Top (+Y)** kamera bakışı |
| **`5`** | **Perspective / Orthographic** kamera geçişi |
| **`Ctrl + Alt + Q` (`4-View`)** | Blender tarzı **4'lü İnceleme Görünümü** (Top, Perspective, Front, Right) |
| **`F` veya `.`** | Kamerayı seçili parçaya veya tüm modele odaklar |
| **`Delete` / `Backspace`** | Seçili parçayı siler / gizler |
| **`Ctrl/Cmd + Z` / `Shift + Z`** | Geri Al (Undo) / İleri Al (Redo) |
| **`Ctrl/Cmd + S` (`💾 Save`)** | Tüm manuel müdahaleleri `src/assets/overrides/<id>.override.json` dosyasına kaydeder |

### Öne Çıkan Oyun Modelleme Özellikleri

- **Kitbash & Oyun Yardımcıları (`+ Add Part / Socket`)**: Sahneye kod yazmadan yeni `Box`, `Cylinder`, `Sphere`, `Capsule`, `SOCKET_*` bağlantı noktası, `UBX_*`/`USP_*` fizik collider veya Vertex-Color geçişli **Slash Arc / Shockwave VFX Mesh** ekleyebilirsiniz.
- **Modelleme Aksiyonları (`Object` Sekmesi)**: Seçili parçayı tek tıkla zemine oturtma (`Snap to Ground`), X ekseninde simetrik kopyalama (`Mirror X Clone`), parçaya tam oturan çarpışma kutusu üretme (`Fit UBX Collider`) ve canlı PBR materyal düzenleme (`Color`, `Metalness`, `Roughness`, `Emissive`).
- **Keyframe Animasyon & Dope Sheet**: Alt panelden yeni animasyon klibi (`+ Clip`) açabilir, `● Auto` kayıt modunda parçaları hareket ettirerek veya `I` tuşuyla keyframe dizerek doğrudan `.glb` içine gömülen Unity/Unreal animasyonları üretebilirsiniz.
- **Gerçek Zamanlı VFX Sandbox (`VFX` Sekmesi)**: `SOCKET_*` noktalarına canlı `Fire`, `Sparks`, `Smoke`, `Muzzle Flash`, `Energy Aura` veya `Thruster` partikülleri bağlayıp test edebilirsiniz. Export sırasında motorlarda (Unity VFX Graph / Shuriken, UE5 Niagara) referans alınabilecek `<AssetName>.vfx.json` şeması otomatik üretilir.
- **Antigravity Senkronizasyonu (`📋 AI Brief` & `📷 Snapshot`)**: Yaptığınız manuel düzenlemeler `src/assets/overrides/` altında JSON olarak tutulduğu için hem `npm run export` CLI tarafından otomatik uygulanır hem de Antigravity'ye *"yaptığım override değişikliklerini koda işle"* dediğinizde doğrudan okunabilir. Detaylı AI modelleme kuralları [AGENTS.md](file:///Users/alien/Development/threejs/game-assets/AGENTS.md) dosyasındadır.
