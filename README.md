# istrota-veri

İstanbul toplu ulaşım verisi. Her gece 03.20'de resmî kaynaklardan yeniden çekilir, denetlenir ve GitHub Pages'te yayımlanır.

- `araclar/`: verileri çeken ve denetleyen Node betikleri
- `assets/veri/`: son veri (ayda bir yenilenir; güncel hali yayındadır)
- `.github/workflows/veri.yml`: gece çalışan iş

## Kurulum

1. Settings > Pages > Source: **GitHub Actions**
2. Actions > Veri > **Run workflow**

## Bakım

Elle bakılması gerekenler **Issues** altında tek kayıtta toplanır. Bir kaynaktan beklenmedik ölçüde az veri gelirse yayın yedi gün bekler; azalma doğruysa Run workflow ekranında "Beklenmeyen azalmayı beklemeden yayımla" işaretlenir.

## Kaynaklar

İBB Açık Veri Portalı, İETT, Metro İstanbul, Şehir Hatları, TCDD Taşımacılık, TUHİM ve OpenStreetMap (© OpenStreetMap katkıda bulunanlar, ODbL). Resmî bir uygulama ya da yayın değildir.
