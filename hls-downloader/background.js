// Hàm hỗ trợ để lấy key lưu trữ riêng cho từng tab
const getStorageKey = (tabId) => `streams_${tabId}`;

// 1. Kiểm tra URL mở rộng (.m3u8) qua sự kiện onBeforeRequest
// Sự kiện này bắt được các request ngay khi chúng sắp xảy ra
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const url = details.url;
    // Kiểm tra đơn giản xem URL có chứa chuỗi .m3u8 hay không
    if (url.includes(".m3u8") || url.includes("m3u8")) {
      saveStream(details.tabId, url);
    }
  },
  { urls: ["<all_urls>"] }
);

// 2. Kiểm tra Header Content-Type (Cách này chính xác hơn)
// Sự kiện này bắt sau khi server đã phản hồi headers, cho phép kiểm tra loại nội dung thực sự
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    const headers = details.responseHeaders;
    if (!headers) return;

    // Tìm header Content-Type (không phân biệt hoa thường)
    const contentTypeHeader = headers.find((h) => h.name.toLowerCase() === "content-type");

    if (contentTypeHeader) {
      const contentType = contentTypeHeader.value.toLowerCase();
      // Kiểm tra các MIME type phổ biến của HLS
      if (
        contentType.includes("application/vnd.apple.mpegurl") ||
        contentType.includes("application/x-mpegurl") ||
        contentType.includes("audio/mpegurl")
      ) {
        saveStream(details.tabId, details.url);
      }
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

// Lưu stream duy nhất vào storage và cập nhật badge
async function saveStream(tabId, url) {
  if (tabId < 0) return; // Bỏ qua các tab hệ thống hoặc không hợp lệ

  const key = getStorageKey(tabId);

  // Lấy danh sách streams hiện có từ local storage
  const data = await chrome.storage.local.get([key]);
  let streams = data[key] || [];

  // Nếu URL chưa tồn tại trong danh sách, thêm vào và cập nhật storage
  if (!streams.includes(url)) {
    streams.push(url);
    await chrome.storage.local.set({ [key]: streams });
    console.log(`[HLS Sniffer] Tìm thấy stream trong tab ${tabId}: ${url}`);

    // Cập nhật Badge (số đếm màu đỏ trên icon extension)
    chrome.action.setBadgeText({
      text: streams.length.toString(),
      tabId: tabId,
    });
    chrome.action.setBadgeBackgroundColor({
      color: "#FF0000",
      tabId: tabId,
    });
  }
}

// Hàm dọn dẹp: Xóa dữ liệu khi tab bị đóng
chrome.tabs.onRemoved.addListener((tabId) => {
  const key = getStorageKey(tabId);
  chrome.storage.local.remove(key);
});

// Hàm xử lý chung để dọn dẹp data khi chuyển trang
function handleNavigation(details) {
  if (details.frameId === 0) {
    // Chỉ xử lý khi frame chính (Main frame) thay đổi, bỏ qua các iframe con
    const key = getStorageKey(details.tabId);
    chrome.storage.local.remove(key);
    chrome.action.setBadgeText({ text: "", tabId: details.tabId });
  }
}

// 1. Bắt sự kiện reload/navigation truyền thống
chrome.webNavigation.onCommitted.addListener(handleNavigation);

// 2. Bắt sự kiện thay đổi History (SPA, thay đổi path bằng pushState/replaceState)
chrome.webNavigation.onHistoryStateUpdated.addListener(handleNavigation);

// 3. Bắt sự kiện thay đổi Hash (#tag1 -> #tag2)
chrome.webNavigation.onReferenceFragmentUpdated.addListener(handleNavigation);
