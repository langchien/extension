// Biến toàn cục để theo dõi trạng thái tải xuống
window.isDownloading = false;

// Lắng nghe tin nhắn từ popup hoặc background script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "DOWNLOAD_HLS") {
    // Kiểm tra xem có đang tải xuống không để tránh xung đột
    if (window.isDownloading) {
      alert("Đang có một tiến trình tải xuống. Vui lòng đợi.");
      return;
    }
    const { url, filename } = request;
    startDownload(url, filename);
  } else if (request.action === "GET_PAGE_INFO") {
    const titleEl = document.querySelector(".name-lesson.ellipsis-1");
    const title = titleEl ? titleEl.textContent.trim() : "";
    sendResponse({ title });
  }
});

/**
 * Bắt đầu quy trình tải xuống HLS (m3u8).
 * Hàm này chịu trách nhiệm điều phối toàn bộ quá trình:
 * 1. Tạo giao diện overlay hiển thị tiến trình.
 * 2. Tải playlist (manifest).
 * 3. Kiểm tra xem đó là Master Playlist (chứa nhiều luồng chất lượng) hay Media Playlist (chứa các segment).
 * 4. Nếu là Master, tự động chọn luồng có chất lượng tốt nhất.
 * 5. Gọi hàm xử lý playlist cụ thể để tải từng segment.
 */
async function startDownload(url, filename) {
  window.isDownloading = true;
  const overlay = createOverlay();

  try {
    updateStatus(overlay, "Đang tải playlist...");
    const { manifestText, baseUrl } = await fetchPlaylist(url);

    // Kiểm tra xem đây có phải là Master Playlist hay không (chứa nhiều stream con)
    if (manifestText.includes("#EXT-X-STREAM-INF")) {
      updateStatus(overlay, "Phát hiện Master Playlist. Đang chọn chất lượng tốt nhất...");
      const mediaPlaylistUrl = parseMasterPlaylist(manifestText, baseUrl);

      updateStatus(overlay, `Đang tải media playlist...`);
      // Tải media playlist thực sự
      const mediaData = await fetchPlaylist(mediaPlaylistUrl);
      await processMediaPlaylist(mediaData.manifestText, mediaData.baseUrl, overlay, filename);
    } else {
      // Đây đã là Media Playlist (chứa các file ts)
      await processMediaPlaylist(manifestText, baseUrl, overlay, filename);
    }
  } catch (err) {
    console.error(err);
    updateStatus(overlay, `Lỗi: ${err.message}`);
    // Tự động đóng overlay sau 8 giây nếu có lỗi
    setTimeout(() => {
      if (document.body.contains(overlay)) document.body.removeChild(overlay);
    }, 8000);
  } finally {
    window.isDownloading = false;
  }
}

/**
 * Tải nội dung text của một URL (dùng cho file .m3u8).
 * Trả về nội dung text và baseUrl để xử lý các đường dẫn tương đối.
 */
async function fetchPlaylist(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Không thể tải playlist: ${url}`);
  const text = await response.text();
  // Lấy đường dẫn cơ sở (ví dụ: http://example.com/video/ -> dùng để nối với segment.ts)
  const baseUrl = url.substring(0, url.lastIndexOf("/") + 1);
  return { manifestText: text, baseUrl };
}

/**
 * Phân tích Master Playlist để tìm luồng có băng thông (bandwidth) cao nhất.
 * @return {string} URL của luồng chất lượng nhất.
 */
function parseMasterPlaylist(manifestText, baseUrl) {
  const lines = manifestText.split("\n");
  let bestUrl = null;
  let maxBandwidth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("#EXT-X-STREAM-INF")) {
      // Cố gắng parse thuộc tính BANDWIDTH
      const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/);
      const bandwidth = bandwidthMatch ? parseInt(bandwidthMatch[1]) : 0;

      // Dòng tiếp theo sẽ là URL của stream đó
      let urlLine = null;
      let j = i + 1;
      while (j < lines.length) {
        const l = lines[j].trim();
        if (l && !l.startsWith("#")) {
          urlLine = l;
          break;
        }
        j++;
      }

      if (urlLine) {
        // So sánh để tìm băng thông lớn nhất (chất lượng tốt nhất)
        if (bandwidth > maxBandwidth || !bestUrl) {
          maxBandwidth = bandwidth;
          bestUrl = urlLine;
        }
      }
    }
  }

  if (!bestUrl) throw new Error("Không tìm thấy luồng nào trong Master Playlist");

  // Xử lý đường dẫn tương đối
  if (!bestUrl.startsWith("http")) {
    bestUrl = baseUrl + bestUrl;
  }
  return bestUrl;
}

/**
 * Xử lý Media Playlist:
 * 1. Parse các segment (.ts).
 * 2. Parse key giải mã (AES-128) nếu có.
 * 3. Tải tuần tự các segment.
 * 4. Giải mã segment nếu bị mã hóa.
 * 5. Sử dụng Mux.js để chuyển đổi các gói tin TS (MPEG-TS) sang MP4 (ISOBMFF) client-side.
 * 6. Gộp và lưu thành file .mp4.
 */
async function processMediaPlaylist(manifestText, baseUrl, overlay, filename) {
  // Các biến dùng cho việc parse
  const lines = manifestText.split("\n");
  let segments = [];
  let currentKey = null;
  let sequenceNumber = 0;

  // --- LOGIC PARSE FILE M3U8 ---
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      sequenceNumber = parseInt(line.split(":")[1]);
      continue;
    }

    // Xử lý dòng chứa thông tin key mã hóa
    if (line.startsWith("#EXT-X-KEY:")) {
      // Định dạng: #EXT-X-KEY:METHOD=AES-128,URI="key.php",IV=0x...
      const info = {};
      const attributes = line.substring(11).split(",");
      // Parse các thuộc tính đơn giản
      for (const attr of attributes) {
        const parts = attr.split("=");
        if (parts.length >= 2) {
          const key = parts[0].trim();
          const val = parts.slice(1).join("=").replace(/"/g, "").trim();
          info[key] = val;
        }
      }

      if (info.METHOD && info.METHOD !== "NONE") {
        let keyUri = info.URI;
        // Xử lý đường dẫn tương đối cho Key URI
        if (keyUri && !keyUri.startsWith("http")) keyUri = baseUrl + keyUri;

        currentKey = {
          method: info.METHOD,
          uri: keyUri,
          iv: info.IV ? hexStringToByte(info.IV) : null,
        };
      } else {
        currentKey = null; // Không mã hóa
      }
      continue;
    }

    if (line.startsWith("#")) continue;

    // Đây là dòng chứa URL của segment
    let segmentUrl = line;
    if (!segmentUrl.startsWith("http")) segmentUrl = baseUrl + segmentUrl;

    segments.push({
      url: segmentUrl,
      key: currentKey,
      seq: sequenceNumber++,
    });
  }

  if (segments.length === 0) throw new Error("Không tìm thấy segment nào.");

  // --- CHUẨN BỊ MUX.JS (Transmuxer) ---
  // Mux.js giúp chuyển đổi MPEG-TS sang MP4 mà không cần encode lại (Transmuxing)
  if (typeof window.muxjs === "undefined") {
    throw new Error("Thư viện Mux.js chưa được tải. Vui lòng kiểm tra lại cài đặt.");
  }

  // Cấu hình keepOriginalTimestamps: true giúp giữ nguyên timecode gốc từ file TS.
  // Điều này thường giúp việc tua (seeking) mượt hơn trên một số trình phát vì tránh việc tính toán lại timestamp bị lệnh.
  const transmuxer = new window.muxjs.mp4.Transmuxer({
    keepOriginalTimestamps: true,
  });
  const mp4Segments = [];

  // Lắng nghe sự kiện data để thu thập các mảnh MP4
  transmuxer.on("data", (segment) => {
    // segment.initSegment: chứa header file MP4 (ftyp, moov) - chỉ phát ra ở segment đầu tiên
    // segment.data: chứa nội dung video (moof, mdat)
    if (segment.initSegment) {
      mp4Segments.push(segment.initSegment);
    }
    mp4Segments.push(segment.data);
  });

  // --- TẢI XUỐNG, GIẢI MÃ VÀ CHUYỂN ĐỔI ---
  const total = segments.length;
  const keyCache = {}; // Cache key để tránh tải lại nhiều lần

  updateStatus(overlay, `Bắt đầu tải và chuyển đổi ${total} segments sang MP4...`);

  for (let i = 0; i < total; i++) {
    const seg = segments[i];

    // Cập nhật trạng thái định kỳ
    if (i % 5 === 0 || i === total - 1) {
      updateStatus(
        overlay,
        `Đang xử lý ${i + 1}/${total} (${Math.round(((i + 1) / total) * 100)}%)`
      );
    }

    // Xử lý tải key giải mã nếu cần
    let keyData = null;
    if (seg.key && seg.key.method === "AES-128") {
      if (!keyCache[seg.key.uri]) {
        const keyResp = await fetch(seg.key.uri);
        if (!keyResp.ok) throw new Error("Không thể tải key mã hóa");
        keyCache[seg.key.uri] = await keyResp.arrayBuffer();
      }
      keyData = keyCache[seg.key.uri];
    }

    // Tải segment video
    const segResp = await fetch(seg.url);
    if (!segResp.ok) throw new Error(`Không thể tải segment ${i}`);
    let chunkData = await segResp.arrayBuffer();

    // Giải mã nếu có key
    if (keyData) {
      let iv;
      if (seg.key.iv) {
        iv = seg.key.iv;
      } else {
        const buffer = new ArrayBuffer(16);
        const view = new DataView(buffer);
        view.setUint32(12, seg.seq, false);
        iv = new Uint8Array(buffer);
      }

      try {
        chunkData = await decryptAES128(chunkData, keyData, iv);
      } catch (decErr) {
        console.error("Lỗi giải mã:", decErr);
        throw new Error("Giải mã segment thất bại.");
      }
    }

    // Đẩy dữ liệu (TS) vào Transmuxer
    transmuxer.push(new Uint8Array(chunkData));

    // Flush sau mỗi một lượng segment nhất định để giải phóng bộ nhớ?
    // Đối với mux.js, tốt nhất là push hết rồi flush ở cuối hoặc flush khi cần thiết.
    // Tuy nhiên, push từng segment là cách an toàn. Mux.js sẽ tự động emit data khi đủ buffer.
  }

  // Kết thúc quy trình, ép transmuxer nhả nốt dữ liệu còn lại
  transmuxer.flush();

  // --- GỘP FILE MP4 ---
  updateStatus(overlay, "Đang gộp file MP4...");

  // Tính tổng kích thước
  let totalLength = 0;
  for (const seg of mp4Segments) {
    totalLength += seg.byteLength;
  }

  const finalBuffer = new Uint8Array(totalLength);
  let offset = 0;
  for (const seg of mp4Segments) {
    finalBuffer.set(seg, offset);
    offset += seg.byteLength;
  }

  // --- LƯU FILE ---
  updateStatus(overlay, "Đang lưu...");
  const blob = new Blob([finalBuffer], { type: "video/mp4" });
  const blobUrl = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = blobUrl;
  // Đảm bảo tên file có đuôi .mp4
  let keys = filename || "video";
  if (!keys.endsWith(".mp4")) keys += ".mp4";
  a.download = keys;

  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);

  updateStatus(overlay, "Hoàn tất! Đã lưu file .mp4");
  setTimeout(() => {
    if (document.body.contains(overlay)) document.body.removeChild(overlay);
  }, 5000);
}

// --- HELPER GIẢI MÃ ---
async function decryptAES128(encryptedData, key, iv) {
  const algorithm = { name: "AES-CBC", iv: iv };
  const keyObj = await window.crypto.subtle.importKey("raw", key, { name: "AES-CBC" }, false, [
    "decrypt",
  ]);
  return await window.crypto.subtle.decrypt(algorithm, keyObj, encryptedData);
}

// Chuyển chuỗi hex thành mảng byte
function hexStringToByte(str) {
  if (!str) return new Uint8Array(0);
  if (str.startsWith("0x") || str.startsWith("0X")) str = str.slice(2);

  const a = [];
  for (let i = 0, len = str.length; i < len; i += 2) {
    a.push(parseInt(str.substr(i, 2), 16));
  }
  return new Uint8Array(a);
}

// --- HELPER GIAO DIỆN ---
function createOverlay() {
  const div = document.createElement("div");
  Object.assign(div.style, {
    position: "fixed",
    bottom: "20px",
    right: "20px",
    backgroundColor: "#222",
    color: "#fff",
    padding: "16px",
    borderRadius: "8px",
    zIndex: "2147483647", // Max z-index
    boxShadow: "0 4px 12px rgba(0,0,0,0.5)",
    fontFamily: "sans-serif",
    fontSize: "14px",
    maxWidth: "300px",
  });
  div.innerText = "Đang khởi tạo...";
  document.body.appendChild(div);
  return div;
}

function updateStatus(el, text) {
  if (el) el.innerText = text;
}
