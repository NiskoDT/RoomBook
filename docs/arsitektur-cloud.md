# Arsitektur Cloud RoomBook

Dokumen ini menjelaskan peran IaaS, PaaS, dan SaaS pada RoomBook, perbedaan lapisan virtualisasinya, dan tren cloud yang dipakai. Lab ini berjalan di infrastruktur kampus lokal, jadi konsepnya sama dengan cloud publik tetapi bukan layanan terkelola publik.

## Masalah kampus

Peminjaman lab dan alat sering dicatat manual, sehingga jadwal bentrok dan status alat tidak jelas. RoomBook memberi satu halaman untuk melihat alat yang tersedia, memesan slot waktu, mengubah, dan membatalkan, sementara admin melihat semua booking.

## Topologi

| Komponen | Peran |
| --- | --- |
| VM `cc2cp` | Control plane Kubernetes, tempat image dibangun |
| VM `cc2wk1`, `cc2wk2` | Worker yang menjalankan Pod web dan database |
| CT/LXC `cc2` | Bastion: akses Tailscale, `kubectl`, dan port-forward |

Alur akses: browser, port-forward dari bastion, Service `roombook-web-svc` (80 ke 8080), lalu salah satu dari dua Pod `roombook-web`. Pod web mengakses database lewat Service `roombook-db-svc` (3306). Data tersimpan di PVC `pvc-roombook-db` dengan StorageClass `local-path`.

## Model layanan

| Model | Pada RoomBook | Tanggung jawab |
| --- | --- | --- |
| IaaS | VM Proxmox dan jaringan virtual | Menyediakan CPU, memori, disk, dan jaringan. Pengelola kluster mengurus sistem operasi VM. |
| PaaS | Kubernetes dan container runtime (containerd) | Pengembang men-deploy workload lewat API kluster. Penjadwalan, replika, dan pemulihan Pod ditangani platform. |
| SaaS | Aplikasi RoomBook | Pengguna memakai layanan jadi lewat browser tanpa mengurus infrastruktur. |

Catatan batas: platform ini dikelola sendiri oleh kelompok, jadi tanggung jawab di lapisan IaaS dan PaaS tidak dialihkan ke penyedia seperti pada cloud publik.

## Virtualisasi

| Lapisan | Kernel | Contoh di proyek |
| --- | --- | --- |
| VM | Kernel tamu sendiri | `cc2cp`, `cc2wk1`, `cc2wk2` di Proxmox |
| CT/LXC | Berbagi kernel host, userspace sendiri | Bastion `cc2` |
| Container aplikasi | Berbagi kernel worker, proses terisolasi | Pod `roombook-web` dan `roombook-db` |

VM memberi isolasi terkuat dengan biaya sumber daya lebih besar. Container paling ringan dan cepat dibuat ulang, sehingga cocok untuk aplikasi yang boleh diganti kapan saja.

## Tren: container orchestration dan cloud-native

- **Replika dan self-healing.** Deployment menjaga dua Pod web di node berbeda lewat `podAntiAffinity`. Jika satu Pod dihapus, Kubernetes membuat penggantinya dan Service meneruskan permintaan ke Pod yang siap.
- **Pemisahan state.** Web bersifat stateless, database berada di StatefulSet dengan volume persisten. Menghapus Pod web tidak menghapus data booking.
- **Konfigurasi deklaratif.** Seluruh resource ditulis sebagai manifest YAML di `k8s/` dan di-deploy lewat workflow CD, sehingga anggota lain dapat mengulang setup yang sama.
- **Kontrol keamanan.** Kredensial database ada di Secret, dan NetworkPolicy membatasi port 3306 hanya untuk Pod berlabel `app=roombook-web`.

## Keterbatasan

Database berjalan sebagai satu replika dengan volume `local-path` yang terikat ke satu node, jadi kegagalan node database menghentikan layanan sampai Pod dijadwalkan ulang. Ketersediaan tinggi database membutuhkan replikasi atau penyimpanan bersama, dan itu di luar lingkup proyek ini.
