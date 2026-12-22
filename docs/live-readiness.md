# Kriteria lulus sebelum uang asli

Dokumen ini ditulis SEBELUM ada hasil, supaya keputusan tidak ditentukan oleh perasaan atau oleh satu minggu yang bagus.
Ini bukan nasihat investasi dan bukan janji untung. Trading uang asli tetap butuh persetujuan eksplisit pemilik, per tahap.

Ringkasan: ada empat gerbang berurutan. Gagal di satu gerbang berarti berhenti dan memperbaiki, bukan melompat.

## Gerbang 0 - Kebersihan operasional (sebelum apa pun)

Semua harus ya:

- [ ] Bot Telegram aktif: peringatan dan ringkasan harian sampai ke ponsel (bukan hanya log).
- [ ] Token GitHub lama dicabut; kunci deploy hanya ada di GitHub Secrets.
- [ ] Salinan cadangan di luar VPS (cadangan hari ini hanya ada di VPS yang sama).
- [ ] Kunci Indodax hanya punya izin yang perlu. Saat ini `canWithdraw=false`; harus tetap begitu.
- [ ] Ada cara mematikan trading dalam satu langkah (tombol jeda di dashboard sudah ada; uji sekali dari ponsel).

## Gerbang 1 - Bukti paper (jalur Vote harian)

Waktu minimal: 90 hari kalender DAN melewati setidaknya satu periode saat BTC di atas rata-rata 50 dan 200 hari
(karena saat BTC di bawahnya, mesin sengaja diam dan tidak ada yang bisa dinilai).

| Ukuran | Lulus bila |
|---|---|
| Jumlah transaksi selesai | >= 30 |
| Return setelah fee dan slippage | > 0, dan tidak bergantung pada 1 transaksi (tanpa transaksi terbaik masih >= 0) |
| Drawdown maksimum paper | <= 12% |
| Rekonsiliasi (`reconciled`) | true di >= 99% keputusan; 0 selisih saldo tak terjelaskan |
| Hari tanpa keputusan karena error | <= 3 |
| Selisih paper vs simulasi ulang (backtest pada periode yang sama) | return paper >= 50% dari return backtest; bila lebih rendah, cari tahu sebabnya dulu |

Tidak dihitung sebagai lulus: periode tanpa transaksi, atau hasil yang hanya baik karena satu koin.

Jalur "Uji 4 jam" dan "Beli turun" hanya eksperimen. Mereka tidak menjadi syarat, dan tidak boleh diganti ke produksi sebelum
punya >= 30 transaksi sendiri dan mengalahkan jalur Vote harian pada Sharpe DAN drawdown pada periode yang sama.

## Gerbang 2 - Bukti biaya nyata

Dari halaman Biaya nyata (data buku order sungguhan):

- [ ] Selama 30 hari berturut-turut, ukuran paper (Rp500 rb) tetap bermedian <= 10 bps tambahan di koin yang dipilih mesin.
- [ ] Koin yang dibeli mesin tidak termasuk koin dengan kasus buruk (p90) di atas 30 bps pada ukuran pilot. Bila ada, koin itu dikeluarkan dari universe pilot.
- [ ] Ukuran order pilot <= 20% dari kedalaman buku sisi terkait pada rentang harga 0,5%.

## Gerbang 3 - Pilot uang asli (kecil, terpisah)

Prasyarat: gerbang 0, 1, 2 lulus DAN persetujuan tertulis dari pemilik di chat untuk fase ini. Kode saat ini sengaja tidak bisa
mengirim order; fase ini butuh pekerjaan terpisah (klien order, batas keras, uji).

Aturan pilot:

- Modal: jumlah yang siap hilang seluruhnya. Disarankan <= 5% dari total aset dan tidak dipinjam.
- Maksimum posisi: 3 koin teratas dulu, maksimum Rp500 rb per order pada minggu pertama.
- Batas keras otomatis: rugi harian >= 1% modal pilot, atau rugi kumulatif >= 8% modal pilot -> trading berhenti dan hanya pemilik yang bisa menyalakan lagi.
- Order hanya limit (tidak market), dengan batas selisih terhadap harga referensi.
- Durasi minimal 60 hari dan >= 15 transaksi nyata.

Lulus pilot bila (semua):

- [ ] Return nyata >= 0 setelah semua biaya, dan >= 50% dari return jalur paper pada periode yang sama.
- [ ] Selisih rata-rata harga isi nyata vs harga isi paper <= 15 bps per sisi.
- [ ] Order gagal atau tidak terisi <= 10%, tanpa order yatim (tercatat di bursa tapi tak dikenal mesin).
- [ ] Rekonsiliasi saldo bursa vs buku mesin: 0 selisih tak terjelaskan.
- [ ] Drawdown nyata <= 10% dari modal pilot.

## Kapan berhenti dan menyelidiki

Salah satu cukup untuk menghentikan dan mematikan trading:

- Selisih saldo bursa vs mesin yang tak terjelaskan.
- Dua keputusan berturut-turut gagal karena error.
- Drawdown melewati batas gerbang yang sedang berjalan.
- Biaya nyata rata-rata > 2x asumsi selama 2 minggu.
- Perubahan aturan Indodax (biaya, pasangan, API) yang belum ditinjau.

## Tahap berikutnya hanya bila pilot lulus

Naikkan modal bertahap (maksimum 2x per tahap, tiap tahap minimal 30 hari tanpa melanggar batas), bukan sekali besar.
Jangan menaikkan risiko per transaksi di atas 0,3% tanpa riset baru dan persetujuan eksplisit.

## Hal yang tidak bisa dijamin kriteria ini

- Lulus kriteria tidak berarti akan untung ke depan; pasar bisa berubah.
- Hasil backtest terbaik adalah sekitar 7-13% per tahun dengan DD sekitar 10%; tahun nol atau negatif tetap mungkin.
- Risiko bursa (peretasan, pembekuan, perubahan aturan) di luar kendali mesin.
