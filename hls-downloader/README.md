# Tài Liệu Phát Triển - HLS Downloader Extension

Tài liệu này cung cấp hướng dẫn cho các nhà phát triển làm việc với dự án HLS Downloader Extension.

## 1. Giới thiệu

Đây là một Chrome Extension giúp phát hiện các liên kết video HLS (`.m3u8`) trên trang web đang duyệt và cho phép người dùng tải xuống video đó dưới dạng file `.mp4` (hoặc `.ts` sau đó convert).

### Luồng hoạt động cơ bản

1.  **Sniffing (Background)**: `background.js` lắng nghe các network request. Nếu phát hiện URL có đuôi `.m3u8` hoặc `Content-Type` là HLS, nó sẽ lưu URL đó vào `chrome.storage.local` và cập nhật badge số lượng lên icon extension.
2.  **Popup (UI)**: Khi người dùng click vào icon, `popup.js` đọc danh sách từ storage và hiển thị.
3.  **Tải xuống (Content Script)**: Khi người dùng bấm "Download", `popup.js` gửi message `DOWNLOAD_HLS` xuống `content.js`. `content.js` chịu trách nhiệm:
    - Tải Playlist (.m3u8).
    - Parse Playlist để lấy danh sách segments (.ts).
    - Tải các segments (tuần tự hoặc song song).
    - Giải mã AES-128 (nếu có).
    - Gộp các segments thành một file binary.
    - Lưu file xuống máy người dùng.

## 2. Cấu trúc Dự án

```
video-hls-download/
├── extension/
│   ├── background.js      # Service worker xử lý sự kiện background
│   ├── content.js         # Script chạy trong ngữ cảnh trang web (tải, xử lý video)
│   ├── manifest.json      # File cấu hình chính của extension
│   ├── popup/
│   │   ├── popup.html     # Giao diện người dùng
│   │   ├── popup.js       # Logic xử lý giao diện
│   │   └── style.css      # (Tùy chọn) Style cho popup
│   └── icons/             # Icon của extension
└── TAI_LIEU_PHAT_TRIEN.md # Tài liệu này
```

## 3. Giải thích Manifest.json

File `manifest.json` là trái tim của Chrome Extension. Dưới đây là giải thích các cấu hình quan trọng được sử dụng trong dự án:

```json
{
  "manifest_version": 3,
  "name": "HLS Video Sniffer",
  "version": "1.0",
  "permissions": [
    "webRequest", // Cần thiết để chặn bắt và phân tích network request (.m3u8)
    "tabs", // Để giao tiếp giữa popup và các tab, lấy thông tin tab
    "downloads", // (Tùy chọn) Nếu dùng API chrome.downloads để quản lý file
    "storage", // Lưu trữ danh sách link video đã tìm thấy
    "webNavigation" // Để biết khi nào tab reload hoặc chuyển trang -> reset badge
  ],
  "host_permissions": [
    "<all_urls>" // Cho phép extension hoạt động trên mọi trang web
  ],
  "background": {
    "service_worker": "background.js" // Script chạy ngầm, không có giao diện
  },
  "action": {
    "default_popup": "popup/popup.html", // Giao diện khi bấm vào icon
    "default_title": "Check HLS Streams"
  },
  "content_scripts": [
    {
      "matches": ["<all_urls>"], // Inject content script vào mọi trang
      "js": ["content.js"] // File script được inject
    }
  ]
}
```

### Lưu ý quan trọng về Permission

- `webRequest`: Trong Manifest V3, `webRequestBlocking` bị hạn chế. Tuy nhiên, chúng ta chỉ cần lắng nghe (`onBeforeRequest`, `onHeadersReceived`) để bắt link, không chặn request, nên quyền `webRequest` thông thường là đủ (kết hợp với `host_permissions`).

## 4. Hướng dẫn Phát triển & Debug

1.  Truy cập `chrome://extensions/`.
2.  Bật **Developer mode** (Góc trên bên phải).
3.  Chọn **Load unpacked** và trỏ đến thư mục `extension`.
4.  Để xem log của `background.js`: Click vào "Service worker" trong thẻ extension.
5.  Để xem log của `content.js`: Mở DevTools (F12) trên trang web bạn đang test -> Console.
6.  Để xem log của `popup.js`: Chuột phải vào icon extension -> Inspect Popup -> Console.
