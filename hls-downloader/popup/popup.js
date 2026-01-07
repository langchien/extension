document.addEventListener("DOMContentLoaded", () => {
  // Lấy danh sách các tab đang hoạt động (active) trong cửa sổ hiện tại
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const currentTab = tabs[0];
    if (currentTab) {
      const key = `streams_${currentTab.id}`;
      // Đọc trực tiếp dữ liệu streams từ local storage theo ID của tab
      chrome.storage.local.get([key], (result) => {
        const streams = result[key] || [];
        // Nếu có streams, hiển thị danh sách, ngược lại hiện thông báo trống
        if (streams.length > 0) {
          renderStreams(streams);
        } else {
          renderEmpty();
        }
      });

      // Yêu cầu lấy thông tin trang (tiêu đề bài học) để tự động điền tên file
      chrome.tabs.sendMessage(currentTab.id, { action: "GET_PAGE_INFO" }, (response) => {
        if (chrome.runtime.lastError) {
          // Content script có thể chưa được inject hoặc chưa sẵn sàng
          return;
        }
        if (response && response.title) {
          const input = document.getElementById("filename-input");
          if (input) {
            input.value = response.title;
          }
        }
      });

      // Logic cho nút "Xóa danh sách"
      const clearBtn = document.getElementById("clear-btn");
      if (clearBtn) {
        clearBtn.onclick = () => {
          chrome.storage.local.remove([key], () => {
            renderEmpty();
            // Xóa badge đếm số lượng trên icon extension
            chrome.action.setBadgeText({ tabId: currentTab.id, text: "" });
          });
        };
      }
    }
  });
});

// Hàm render danh sách các stream tìm thấy lên giao diện popup
function renderStreams(streams) {
  const list = document.getElementById("stream-list");
  const status = document.getElementById("status");

  list.innerHTML = "";
  status.style.display = "none"; // Ẩn thông báo "trống"

  streams.forEach((url, index) => {
    const li = document.createElement("li");
    li.className = "stream-item";

    // Hiển thị URL của stream
    const urlDisplay = document.createElement("span");
    urlDisplay.className = "stream-url";
    urlDisplay.textContent = url;

    // Nhóm nút chức năng
    const btnGroup = document.createElement("div");
    btnGroup.className = "btn-group";

    // Nút Copy
    const btnCopy = document.createElement("button");
    btnCopy.className = "btn-copy";
    btnCopy.textContent = "Copy Link";
    btnCopy.onclick = () => {
      navigator.clipboard.writeText(url);
      btnCopy.textContent = "Copied!";
      setTimeout(() => (btnCopy.textContent = "Copy Link"), 1500);
    };

    // Nút Download MP4 (Gửi yêu cầu xuống Content Script để xử lý)
    const btnDownload = document.createElement("button");
    btnDownload.className = "btn-download";
    btnDownload.textContent = "Download MP4";
    btnDownload.onclick = () => {
      const filenameInput = document.getElementById("filename-input");
      // Lấy tên file từ input, nếu trống thì tạo tên ngẫu nhiên theo thời gian
      const filename = filenameInput.value.trim() || `video_${Date.now()}`;

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]) {
          // Gửi message xuống content script của tab hiện tại để bắt đầu tải
          chrome.tabs.sendMessage(tabs[0].id, {
            action: "DOWNLOAD_HLS",
            url: url,
            filename: filename,
          });
          window.close(); // Đóng popup sau khi bấm tải
        }
      });
    };

    btnGroup.appendChild(btnCopy);
    btnGroup.appendChild(btnDownload);

    li.appendChild(urlDisplay);
    li.appendChild(btnGroup);
    list.appendChild(li);
  });
}

// Hàm hiển thị trạng thái khi không tìm thấy stream nào
function renderEmpty() {
  const status = document.getElementById("status");
  status.textContent = "No HLS streams detected on this page.";
  status.style.display = "block";
}
