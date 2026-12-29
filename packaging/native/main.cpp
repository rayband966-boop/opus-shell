// Opus Shell desktop window.
// A small native app that uses the webview that comes with the operating system
// (WebKitGTK on Linux, WebView2 on Windows). No Chrome, Chromium or Electron is bundled.
// It starts the bundled Opus Shell server ("opus-server" next to this program)
// and opens the app in a native window. When the window closes, the server stops.
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#endif

#include "webview.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>
#include <thread>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#else
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace fs = std::filesystem;

static const char *URL_PREFIX = "OPUS_SERVER_URL=";

static std::string trim_cr(std::string s) {
  while (!s.empty() && (s.back() == '\r' || s.back() == '\n')) s.pop_back();
  return s;
}

static void show_error(const std::string &message) {
#ifdef _WIN32
  MessageBoxA(nullptr, message.c_str(), "Opus Shell", MB_ICONERROR | MB_OK);
#else
  std::fprintf(stderr, "Opus Shell: %s\n", message.c_str());
  std::fflush(stderr);
#endif
}

static fs::path executable_dir() {
#ifdef _WIN32
  std::vector<wchar_t> buf(MAX_PATH);
  for (;;) {
    DWORD n = GetModuleFileNameW(nullptr, buf.data(), static_cast<DWORD>(buf.size()));
    if (n == 0) return fs::current_path();
    if (n < buf.size() - 1) return fs::path(std::wstring(buf.data(), n)).parent_path();
    buf.resize(buf.size() * 2);
  }
#else
  char buf[PATH_MAX];
  ssize_t n = readlink("/proc/self/exe", buf, sizeof(buf) - 1);
  if (n <= 0) return fs::current_path();
  buf[n] = '\0';
  return fs::path(buf).parent_path();
#endif
}

struct server_process {
  std::string url;
  bool started = false;
#ifdef _WIN32
  HANDLE process = nullptr;
  HANDLE pipe = nullptr;
#else
  pid_t pid = -1;
#endif

  void stop() {
#ifdef _WIN32
    if (process) {
      TerminateProcess(process, 0);
      WaitForSingleObject(process, 2000);
      CloseHandle(process);
      process = nullptr;
    }
    if (pipe) {
      CloseHandle(pipe);
      pipe = nullptr;
    }
#else
    if (pid > 0) {
      kill(pid, SIGTERM);
      bool exited = false;
      for (int i = 0; i < 30; i++) {
        if (waitpid(pid, nullptr, WNOHANG) == pid) {
          exited = true;
          break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
      }
      if (!exited) {
        kill(pid, SIGKILL);
        waitpid(pid, nullptr, 0);
      }
      pid = -1;
    }
#endif
  }
};

#ifndef _WIN32
static bool drain_fd_has_url(int fd, std::string &buffer, std::string &log, server_process &sp) {
  char tmp[4096];
  ssize_t n = read(fd, tmp, sizeof(tmp));
  if (n <= 0) return false;
  buffer.append(tmp, static_cast<size_t>(n));
  size_t nl;
  while ((nl = buffer.find('\n')) != std::string::npos) {
    std::string line = trim_cr(buffer.substr(0, nl));
    buffer.erase(0, nl + 1);
    log += line + "\n";
    std::string prefix = URL_PREFIX;
    if (line.rfind(prefix, 0) == 0) {
      sp.url = line.substr(prefix.size());
      return true;
    }
  }
  return false;
}

static bool start_server_posix(const fs::path &server_path, server_process &sp, std::string &error) {
  int fds[2];
  if (pipe(fds) != 0) {
    error = "Could not create a pipe for the Opus Shell server.";
    return false;
  }
  pid_t pid = fork();
  if (pid < 0) {
    close(fds[0]);
    close(fds[1]);
    error = "Could not start the Opus Shell server.";
    return false;
  }
  if (pid == 0) {
    close(fds[0]);
    dup2(fds[1], STDOUT_FILENO);
    dup2(fds[1], STDERR_FILENO);
    close(fds[1]);
    setenv("OPUS_DESKTOP", "1", 1);
    std::string p = server_path.string();
    execl(p.c_str(), p.c_str(), static_cast<char *>(nullptr));
    _exit(127);
  }
  close(fds[1]);
  sp.pid = pid;
  std::string buffer;
  std::string log;
  auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(25);
  bool found = false;
  while (std::chrono::steady_clock::now() < deadline) {
    struct pollfd pfd;
    pfd.fd = fds[0];
    pfd.events = POLLIN;
    pfd.revents = 0;
    int pr = poll(&pfd, 1, 200);
    if (pr > 0 && (pfd.revents & (POLLIN | POLLHUP))) {
      if (drain_fd_has_url(fds[0], buffer, log, sp)) {
        found = true;
        break;
      }
    } else if (pr == 0) {
      int status = 0;
      pid_t r = waitpid(pid, &status, WNOHANG);
      if (r == pid) {
        // Read whatever is left before giving up.
        drain_fd_has_url(fds[0], buffer, log, sp);
        sp.pid = -1;
        break;
      }
    }
  }
  if (found) {
    sp.started = true;
    // Keep reading in the background so the server never blocks on a full pipe.
    std::thread([fd = fds[0]]() {
      char tmp[4096];
      for (;;) {
        ssize_t r = read(fd, tmp, sizeof(tmp));
        if (r <= 0) break;
      }
    }).detach();
    return true;
  }
  error = "The Opus Shell server did not start.";
  if (!log.empty()) {
    error += "\n\nServer output:\n";
    error += log.size() > 1500 ? log.substr(log.size() - 1500) : log;
  }
  sp.stop();
  close(fds[0]);
  return false;
}
#else
static bool drain_handle_has_url(HANDLE pipe, std::string &buffer, std::string &log, server_process &sp) {
  DWORD avail = 0;
  if (!PeekNamedPipe(pipe, nullptr, 0, nullptr, &avail, nullptr) || avail == 0) return false;
  std::vector<char> tmp(avail > 8192 ? 8192 : avail);
  DWORD got = 0;
  if (!ReadFile(pipe, tmp.data(), static_cast<DWORD>(tmp.size()), &got, nullptr) || got == 0) return false;
  buffer.append(tmp.data(), got);
  size_t nl;
  while ((nl = buffer.find('\n')) != std::string::npos) {
    std::string line = trim_cr(buffer.substr(0, nl));
    buffer.erase(0, nl + 1);
    log += line + "\n";
    std::string prefix = URL_PREFIX;
    if (line.rfind(prefix, 0) == 0) {
      sp.url = line.substr(prefix.size());
      return true;
    }
  }
  return false;
}

static bool start_server_win(const fs::path &server_path, server_process &sp, std::string &error) {
  SECURITY_ATTRIBUTES sa;
  sa.nLength = sizeof(sa);
  sa.lpSecurityDescriptor = nullptr;
  sa.bInheritHandle = TRUE;
  HANDLE h_read = nullptr;
  HANDLE h_write = nullptr;
  if (!CreatePipe(&h_read, &h_write, &sa, 0)) {
    error = "Could not create a pipe for the Opus Shell server.";
    return false;
  }
  SetHandleInformation(h_read, HANDLE_FLAG_INHERIT, 0);

  STARTUPINFOW si;
  ZeroMemory(&si, sizeof(si));
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdOutput = h_write;
  si.hStdError = h_write;
  si.hStdInput = nullptr;
  PROCESS_INFORMATION pi;
  ZeroMemory(&pi, sizeof(pi));

  std::wstring cmd = L"\"" + server_path.wstring() + L"\"";
  std::wstring cwd = server_path.parent_path().wstring();
  SetEnvironmentVariableW(L"OPUS_DESKTOP", L"1");
  BOOL ok = CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr,
                           cwd.empty() ? nullptr : cwd.c_str(), &si, &pi);
  CloseHandle(h_write);
  if (!ok) {
    CloseHandle(h_read);
    error = "Could not start opus-server.exe. Make sure it is in the same folder as OpusShell.exe.";
    return false;
  }
  sp.process = pi.hProcess;
  sp.pipe = h_read;
  CloseHandle(pi.hThread);

  std::string buffer;
  std::string log;
  auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(25);
  bool found = false;
  while (std::chrono::steady_clock::now() < deadline) {
    if (drain_handle_has_url(h_read, buffer, log, sp)) {
      found = true;
      break;
    }
    if (WaitForSingleObject(sp.process, 0) == WAIT_OBJECT_0) {
      if (!drain_handle_has_url(h_read, buffer, log, sp)) break;
      break;
    }
    Sleep(50);
  }
  if (found) {
    sp.started = true;
    // Drain output in the background so the server never blocks on a full pipe.
    std::thread([pipe = h_read]() {
      char tmp[4096];
      DWORD got = 0;
      for (;;) {
        if (!ReadFile(pipe, tmp, sizeof(tmp), &got, nullptr) || got == 0) break;
      }
    }).detach();
    return true;
  }
  error = "The Opus Shell server did not start.";
  if (!log.empty()) {
    error += "\n\nServer output:\n";
    error += log.size() > 1500 ? log.substr(log.size() - 1500) : log;
  }
  sp.stop();
  return false;
}
#endif

static int run_app() {
  fs::path dir = executable_dir();
#ifdef _WIN32
  fs::path server_path = dir / L"opus-server.exe";
#else
  fs::path server_path = dir / "opus-server";
#endif
  if (!fs::exists(server_path)) {
    show_error("The Opus Shell server file is missing next to the app:\n" + server_path.string() +
               "\n\nExtract the whole app folder, or install the app again.");
    return 1;
  }

  server_process server;
  std::string error;
#ifdef _WIN32
  if (!start_server_win(server_path, server, error)) {
#else
  if (!start_server_posix(server_path, server, error)) {
#endif
    show_error(error);
    return 1;
  }

  int code = 0;
  try {
    webview::webview w(false, nullptr);
    w.set_title("Opus Shell");
    w.set_size(1320, 860, WEBVIEW_HINT_NONE);
    w.navigate(server.url);
    w.run();
  } catch (const std::exception &e) {
    show_error(std::string("Opus Shell could not open its window.\n\n") + e.what() +
               "\n\nOn Windows, install the Microsoft Edge WebView2 Runtime (it is already on Windows 10 and 11 "
               "in almost all cases). On Linux, install libwebkit2gtk-4.1-0.");
    code = 1;
  }
  server.stop();
  return code;
}

#ifdef _WIN32
int WINAPI WinMain(HINSTANCE, HINSTANCE, LPSTR, int) { return run_app(); }
#else
int main() { return run_app(); }
#endif
