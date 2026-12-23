#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "libobsensor/ObSensor.h"

static std::atomic<bool> g_running(true);
static std::atomic<bool> g_paused(false);

static BOOL WINAPI handle_console_ctrl(DWORD ctrl_type) {
    if (ctrl_type == CTRL_C_EVENT || ctrl_type == CTRL_BREAK_EVENT ||
        ctrl_type == CTRL_CLOSE_EVENT || ctrl_type == CTRL_SHUTDOWN_EVENT) {
        g_running.store(false);
        return TRUE;
    }
    return FALSE;
}

static void handle_sigint(int) {
    g_running.store(false);
}

static bool check_ob_err(ob_error *err, const char *ctx, bool silent = false) {
    if (!err) return false;
    if (!silent) {
        fprintf(stderr, "[OB ERR] %s: %s (func: %s)\n",
                ctx,
                ob_error_message(err) ? ob_error_message(err) : "unknown",
                ob_error_function(err) ? ob_error_function(err) : "?");
    }
    ob_delete_error(err);
    return true;
}

static const char *format_to_str(ob_format fmt) {
    switch (fmt) {
        case OB_FORMAT_Y16:   return "y16";
        case OB_FORMAT_Y8:    return "y8";
        case OB_FORMAT_RGB:   return "rgb24";
        case OB_FORMAT_BGR:   return "bgr24";
        case OB_FORMAT_MJPG:  return "mjpg";
        case OB_FORMAT_YUYV:  return "yuyv";
        case OB_FORMAT_UYVY:  return "uyvy";
        default:              return "other";
    }
}

struct FrameBuf {
    std::mutex mtx;
    std::vector<uint8_t> data;
    uint32_t width = 0;
    uint32_t height = 0;
    uint64_t index = 0;
    float scale = 1.0f;
    std::string format;
    double fps = 0.0;
    uint32_t fps_count = 0;
    std::chrono::steady_clock::time_point fps_t0 = std::chrono::steady_clock::now();

    void tick_fps() {
        fps_count++;
        auto now = std::chrono::steady_clock::now();
        double dt = std::chrono::duration<double>(now - fps_t0).count();
        if (dt >= 0.5) {
            fps = fps_count / dt;
            fps_count = 0;
            fps_t0 = now;
        }
    }
};

struct DeviceState {
    std::string name = "Unknown";
    std::string serial = "-";
    std::string firmware = "-";
    int vid = 0;
    int pid = 0;
    bool connected = false;
    bool has_depth = false;
    bool has_ir = false;
    bool has_color = false;
    bool laser_supported = false;
    bool laser_on = true;
    float depth_fx = 0.0f;
    float depth_fy = 0.0f;
    float depth_cx = 0.0f;
    float depth_cy = 0.0f;
    std::string last_error;
    std::mutex info_mtx;

    ob_pipeline *pipe = nullptr;
    ob_device *dev = nullptr;
    std::mutex dev_mtx;

    FrameBuf depth;
    FrameBuf ir;
    FrameBuf color;
};

static DeviceState g_state;

static ob_stream_profile *pick_best_profile(ob_pipeline *pipe, ob_stream_type st, ob_format preferred_fmt, ob_format fallback_fmt) {
    ob_error *err = nullptr;
    ob_sensor_type sensor_type = OB_SENSOR_UNKNOWN;
    if (st == OB_STREAM_DEPTH) sensor_type = OB_SENSOR_DEPTH;
    else if (st == OB_STREAM_IR) sensor_type = OB_SENSOR_IR;
    else if (st == OB_STREAM_COLOR) sensor_type = OB_SENSOR_COLOR;

    ob_stream_profile_list *list = ob_pipeline_get_stream_profile_list(pipe, sensor_type, &err);
    if (check_ob_err(err, "get_stream_profile_list", true) || !list) {
        return nullptr;
    }

    ob_stream_profile *chosen = nullptr;
    uint32_t count = ob_stream_profile_list_count(list, &err);
    if (check_ob_err(err, "profile_list_count", true)) count = 0;

    auto try_pick = [&](ob_format target_fmt, uint32_t pref_w, uint32_t pref_h) -> ob_stream_profile * {
        for (uint32_t i = 0; i < count; ++i) {
            ob_error *e = nullptr;
            ob_stream_profile *p = ob_stream_profile_list_get_profile(list, (int)i, &e);
            if (check_ob_err(e, "get_profile", true) || !p) continue;
            ob_format fmt = ob_stream_profile_format(p, &e);
            check_ob_err(e, "profile_format", true);
            uint32_t w = ob_video_stream_profile_width(p, &e);
            check_ob_err(e, "profile_width", true);
            uint32_t h = ob_video_stream_profile_height(p, &e);
            check_ob_err(e, "profile_height", true);

            if ((target_fmt == OB_FORMAT_UNKNOWN || fmt == target_fmt) && (pref_w == 0 || (w == pref_w && h == pref_h))) {
                return p;
            }
            ob_delete_stream_profile(p, &e);
            check_ob_err(e, "del_profile", true);
        }
        return nullptr;
    };

    // Prefer 640x480 or 640x400 with requested format; fallback to SDK default profile (#0)
    if (preferred_fmt != OB_FORMAT_UNKNOWN) {
        chosen = try_pick(preferred_fmt, 640, 480);
        if (!chosen) chosen = try_pick(preferred_fmt, 640, 400);
        if (!chosen) chosen = try_pick(preferred_fmt, 0, 0);
    }
    if (!chosen && fallback_fmt != OB_FORMAT_UNKNOWN) {
        chosen = try_pick(fallback_fmt, 640, 480);
        if (!chosen) chosen = try_pick(fallback_fmt, 640, 400);
        if (!chosen) chosen = try_pick(fallback_fmt, 0, 0);
    }
    if (!chosen && count > 0) {
        ob_error *e = nullptr;
        chosen = ob_stream_profile_list_get_profile(list, 0, &e);
        if (check_ob_err(e, "get_default_profile", true)) chosen = nullptr;
    }

    ob_error *del_err = nullptr;
    ob_delete_stream_profile_list(list, &del_err);
    check_ob_err(del_err, "del_profile_list", true);
    return chosen;
}

static bool try_start_pipeline(ob_pipeline *pipe, bool want_depth, bool want_ir, bool want_color) {
    ob_error *err = nullptr;
    ob_config *cfg = ob_create_config(&err);
    if (check_ob_err(err, "create_config") || !cfg) return false;

    bool any = false;
    if (want_depth) {
        ob_stream_profile *dp = pick_best_profile(pipe, OB_STREAM_DEPTH, OB_FORMAT_Y16, OB_FORMAT_UNKNOWN);
        if (dp) {
            ob_config_enable_stream(cfg, dp, &err);
            if (!check_ob_err(err, "enable_depth")) any = true;
            ob_delete_stream_profile(dp, &err);
            check_ob_err(err, "del_dp", true);
        }
    }
    if (want_ir) {
        ob_stream_profile *ip = pick_best_profile(pipe, OB_STREAM_IR, OB_FORMAT_Y8, OB_FORMAT_Y16);
        if (ip) {
            ob_config_enable_stream(cfg, ip, &err);
            if (!check_ob_err(err, "enable_ir")) any = true;
            ob_delete_stream_profile(ip, &err);
            check_ob_err(err, "del_ip", true);
        }
    }
    if (want_color) {
        ob_stream_profile *cp = pick_best_profile(pipe, OB_STREAM_COLOR, OB_FORMAT_MJPG, OB_FORMAT_RGB);
        if (cp) {
            ob_config_enable_stream(cfg, cp, &err);
            if (!check_ob_err(err, "enable_color")) any = true;
            ob_delete_stream_profile(cp, &err);
            check_ob_err(err, "del_cp", true);
        }
    }

    if (!any) {
        ob_delete_config(cfg, &err);
        check_ob_err(err, "del_cfg", true);
        return false;
    }

    ob_pipeline_start_with_config(pipe, cfg, &err);
    bool failed = check_ob_err(err, "pipeline_start_with_config");
    ob_delete_config(cfg, &err);
    check_ob_err(err, "del_cfg", true);

    if (!failed) {
        ob_error *pe = nullptr;
        ob_camera_param cam = ob_pipeline_get_camera_param(pipe, &pe);
        if (!check_ob_err(pe, "get_camera_param", true)) {
            std::lock_guard<std::mutex> lk(g_state.info_mtx);
            g_state.depth_fx = cam.depthIntrinsic.fx;
            g_state.depth_fy = cam.depthIntrinsic.fy;
            g_state.depth_cx = cam.depthIntrinsic.cx;
            g_state.depth_cy = cam.depthIntrinsic.cy;
        }
        std::lock_guard<std::mutex> lk(g_state.info_mtx);
        g_state.has_depth = want_depth;
        g_state.has_ir = want_ir;
        g_state.has_color = want_color;
    }
    return !failed;
}

static void capture_thread_func() {
    ob_error *err = nullptr;
    ob_pipeline *pipe = ob_create_pipeline(&err);
    if (check_ob_err(err, "ob_create_pipeline") || !pipe) {
        std::lock_guard<std::mutex> lk(g_state.info_mtx);
        g_state.last_error = "Failed to create Orbbec pipeline (is camera plugged in?)";
        return;
    }

    ob_device *dev = ob_pipeline_get_device(pipe, &err);
    if (!check_ob_err(err, "get_device") && dev) {
        ob_device_info *info = ob_device_get_device_info(dev, &err);
        if (!check_ob_err(err, "get_device_info") && info) {
            std::lock_guard<std::mutex> lk(g_state.info_mtx);
            const char *nm = ob_device_info_name(info, &err); check_ob_err(err, "name", true);
            const char *sn = ob_device_info_serial_number(info, &err); check_ob_err(err, "sn", true);
            const char *fw = ob_device_info_firmware_version(info, &err); check_ob_err(err, "fw", true);
            g_state.name = nm ? nm : "Orbbec Device";
            g_state.serial = sn ? sn : "-";
            g_state.firmware = fw ? fw : "-";
            g_state.vid = ob_device_info_vid(info, &err); check_ob_err(err, "vid", true);
            g_state.pid = ob_device_info_pid(info, &err); check_ob_err(err, "pid", true);
            ob_delete_device_info(info, &err); check_ob_err(err, "del_info", true);
        }

        // Check laser support
        bool laser_sup = ob_device_is_property_supported(dev, OB_PROP_LASER_BOOL, OB_PERMISSION_READ_WRITE, &err);
        check_ob_err(err, "laser_sup", true);
        g_state.laser_supported = laser_sup;
        if (laser_sup) {
            g_state.laser_on = ob_device_get_bool_property(dev, OB_PROP_LASER_BOOL, &err);
            check_ob_err(err, "laser_get", true);
        }

        {
            std::lock_guard<std::mutex> lk(g_state.dev_mtx);
            g_state.pipe = pipe;
            g_state.dev = dev;
        }
    }

    // Try best stream combination (DaBai DC1 sometimes prefers Depth+IR or Depth+Color)
    bool started = false;
    if (!started) started = try_start_pipeline(pipe, true, true, true);
    if (!started) started = try_start_pipeline(pipe, true, true, false);
    if (!started) started = try_start_pipeline(pipe, true, false, true);
    if (!started) started = try_start_pipeline(pipe, true, false, false);

    if (!started) {
        std::lock_guard<std::mutex> lk(g_state.info_mtx);
        g_state.last_error = "Could not start any Orbbec stream profile.";
        fprintf(stderr, "[BRIDGE] Could not start any stream combination.\n");
        ob_delete_pipeline(pipe, &err);
        check_ob_err(err, "del_pipe", true);
        return;
    }

    {
        std::lock_guard<std::mutex> lk(g_state.info_mtx);
        g_state.connected = true;
        printf("[BRIDGE] Connected: %s (VID:0x%04X PID:0x%04X SN:%s FW:%s)\n",
               g_state.name.c_str(), g_state.vid, g_state.pid,
               g_state.serial.c_str(), g_state.firmware.c_str());
        printf("[BRIDGE] Active streams -> Depth:%d IR:%d Color:%d\n",
               g_state.has_depth, g_state.has_ir, g_state.has_color);
        fflush(stdout);
    }

    while (g_running.load()) {
        if (g_paused.load()) {
            // Release pipeline & camera device completely so WebRTC/other apps can open it
            ob_pipeline_stop(pipe, &err);
            check_ob_err(err, "pipeline_stop_pause", true);
            {
                std::lock_guard<std::mutex> lk(g_state.info_mtx);
                g_state.connected = false;
                g_state.has_depth = false;
                g_state.has_ir = false;
                g_state.has_color = false;
            }
            {
                std::lock_guard<std::mutex> lk(g_state.dev_mtx);
                g_state.dev = nullptr;
                g_state.pipe = nullptr;
            }
            ob_delete_pipeline(pipe, &err);
            check_ob_err(err, "del_pipeline_pause", true);
            pipe = nullptr;
            printf("[BRIDGE] Paused: camera released.\n");
            fflush(stdout);

            while (g_running.load() && g_paused.load()) {
                std::this_thread::sleep_for(std::chrono::milliseconds(100));
            }
            if (!g_running.load()) break;

            // Recreate and restart pipeline on resume
            pipe = ob_create_pipeline(&err);
            if (check_ob_err(err, "recreate_pipeline") || !pipe) {
                std::lock_guard<std::mutex> lk(g_state.info_mtx);
                g_state.last_error = "Failed to reopen Orbbec pipeline on resume";
                std::this_thread::sleep_for(std::chrono::milliseconds(300));
                continue;
            }
            dev = ob_pipeline_get_device(pipe, &err);
            if (!check_ob_err(err, "get_device_resume") && dev) {
                std::lock_guard<std::mutex> lk(g_state.dev_mtx);
                g_state.pipe = pipe;
                g_state.dev = dev;
            }
            bool ok_resume = try_start_pipeline(pipe, true, true, true);
            if (!ok_resume) ok_resume = try_start_pipeline(pipe, true, true, false);
            if (!ok_resume) ok_resume = try_start_pipeline(pipe, true, false, true);
            if (!ok_resume) ok_resume = try_start_pipeline(pipe, true, false, false);
            if (ok_resume) {
                std::lock_guard<std::mutex> lk(g_state.info_mtx);
                g_state.connected = true;
                g_state.last_error.clear();
                printf("[BRIDGE] Resumed: pipeline restarted.\n");
                fflush(stdout);
            } else {
                std::lock_guard<std::mutex> lk(g_state.info_mtx);
                g_state.last_error = "Failed to restart streams on resume";
                ob_delete_pipeline(pipe, &err);
                check_ob_err(err, "del_pipe_resume_fail", true);
                pipe = nullptr;
                std::this_thread::sleep_for(std::chrono::milliseconds(300));
                continue;
            }
        }

        if (!pipe) {
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
            continue;
        }

        ob_error *fe = nullptr;
        ob_frame *frameset = ob_pipeline_wait_for_frameset(pipe, 200, &fe);
        if (check_ob_err(fe, "wait_for_frameset", true) || !frameset) {
            continue;
        }

        // DEPTH
        ob_frame *df = ob_frameset_depth_frame(frameset, &fe);
        check_ob_err(fe, "depth_frame", true);
        if (df) {
            uint32_t w = ob_video_frame_width(df, &fe); check_ob_err(fe, "dw", true);
            uint32_t h = ob_video_frame_height(df, &fe); check_ob_err(fe, "dh", true);
            uint32_t sz = ob_frame_data_size(df, &fe); check_ob_err(fe, "dsz", true);
            void *ptr = ob_frame_data(df, &fe); check_ob_err(fe, "dptr", true);
            uint64_t idx = ob_frame_index(df, &fe); check_ob_err(fe, "didx", true);
            float scale = ob_depth_frame_get_value_scale(df, &fe); check_ob_err(fe, "dscale", true);
            if (scale <= 0.0f) scale = 1.0f;

            if (ptr && sz > 0) {
                std::lock_guard<std::mutex> lk(g_state.depth.mtx);
                g_state.depth.data.resize(sz);
                memcpy(g_state.depth.data.data(), ptr, sz);
                g_state.depth.width = w;
                g_state.depth.height = h;
                g_state.depth.index = idx;
                g_state.depth.scale = scale;
                g_state.depth.format = "y16";
                g_state.depth.tick_fps();
            }
            ob_delete_frame(df, &fe); check_ob_err(fe, "del_df", true);
        }

        // IR
        ob_frame *irf = ob_frameset_ir_frame(frameset, &fe);
        check_ob_err(fe, "ir_frame", true);
        if (irf) {
            uint32_t w = ob_video_frame_width(irf, &fe); check_ob_err(fe, "irw", true);
            uint32_t h = ob_video_frame_height(irf, &fe); check_ob_err(fe, "irh", true);
            uint32_t sz = ob_frame_data_size(irf, &fe); check_ob_err(fe, "irsz", true);
            void *ptr = ob_frame_data(irf, &fe); check_ob_err(fe, "irptr", true);
            uint64_t idx = ob_frame_index(irf, &fe); check_ob_err(fe, "iridx", true);
            ob_format fmt = ob_frame_format(irf, &fe); check_ob_err(fe, "irfmt", true);

            if (ptr && sz > 0 && w > 0 && h > 0) {
                std::lock_guard<std::mutex> lk(g_state.ir.mtx);
                size_t pixels = (size_t)w * h;
                if (fmt == OB_FORMAT_Y8 && sz >= pixels) {
                    g_state.ir.data.resize(pixels);
                    memcpy(g_state.ir.data.data(), ptr, pixels);
                    g_state.ir.format = "y8";
                } else if (sz >= pixels * 2) {
                    // Handles Y10 / Y11 / Y12 / Y14 / Y16 stored in 16-bit containers
                    int bits = (int)ob_video_frame_pixel_available_bit_size(irf, &fe);
                    check_ob_err(fe, "ir_bits", true);
                    if (bits <= 8) bits = (fmt == OB_FORMAT_Y16) ? 16 : 10;
                    int shift = (bits > 8) ? (bits - 8) : 0;
                    g_state.ir.data.resize(pixels);
                    const uint16_t *src = reinterpret_cast<const uint16_t *>(ptr);
                    for (size_t i = 0; i < pixels; ++i) {
                        uint32_t v = src[i] >> shift;
                        g_state.ir.data[i] = (uint8_t)(v > 255 ? 255 : v);
                    }
                    g_state.ir.format = "y8";
                } else {
                    g_state.ir.data.resize(sz);
                    memcpy(g_state.ir.data.data(), ptr, sz);
                    g_state.ir.format = format_to_str(fmt);
                }
                g_state.ir.width = w;
                g_state.ir.height = h;
                g_state.ir.index = idx;
                g_state.ir.tick_fps();
            }
            ob_delete_frame(irf, &fe); check_ob_err(fe, "del_irf", true);
        }

        // COLOR
        ob_frame *cf = ob_frameset_color_frame(frameset, &fe);
        check_ob_err(fe, "color_frame", true);
        if (cf) {
            uint32_t w = ob_video_frame_width(cf, &fe); check_ob_err(fe, "cw", true);
            uint32_t h = ob_video_frame_height(cf, &fe); check_ob_err(fe, "ch", true);
            uint32_t sz = ob_frame_data_size(cf, &fe); check_ob_err(fe, "csz", true);
            void *ptr = ob_frame_data(cf, &fe); check_ob_err(fe, "cptr", true);
            uint64_t idx = ob_frame_index(cf, &fe); check_ob_err(fe, "cidx", true);
            ob_format fmt = ob_frame_format(cf, &fe); check_ob_err(fe, "cfmt", true);

            if (ptr && sz > 0) {
                std::lock_guard<std::mutex> lk(g_state.color.mtx);
                g_state.color.data.resize(sz);
                memcpy(g_state.color.data.data(), ptr, sz);
                g_state.color.width = w;
                g_state.color.height = h;
                g_state.color.index = idx;
                g_state.color.format = format_to_str(fmt);
                g_state.color.tick_fps();
            }
            ob_delete_frame(cf, &fe); check_ob_err(fe, "del_cf", true);
        }

        ob_delete_frame(frameset, &fe);
        check_ob_err(fe, "del_frameset", true);
    }

    if (pipe) {
        ob_pipeline_stop(pipe, &err);
        check_ob_err(err, "pipeline_stop", true);
        {
            std::lock_guard<std::mutex> lk(g_state.dev_mtx);
            g_state.dev = nullptr;
            g_state.pipe = nullptr;
        }
        ob_delete_pipeline(pipe, &err);
        check_ob_err(err, "del_pipeline", true);
    }
}

static void send_all(SOCKET s, const char *buf, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        int chunk = (int)((len - sent > 65536) ? 65536 : (len - sent));
        int r = send(s, buf + sent, chunk, 0);
        if (r <= 0) break;
        sent += (size_t)r;
    }
}

static void send_http_response(SOCKET s, int code, const char *status_text,
                               const char *content_type,
                               const std::string &extra_headers,
                               const void *body, size_t body_len) {
    std::ostringstream hdr;
    hdr << "HTTP/1.1 " << code << " " << status_text << "\r\n"
        << "Content-Type: " << content_type << "\r\n"
        << "Content-Length: " << body_len << "\r\n"
        << "Access-Control-Allow-Origin: *\r\n"
        << "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        << "Access-Control-Expose-Headers: X-Width, X-Height, X-Scale, X-Fps, X-Frame-Index, X-Format\r\n"
        << "Cache-Control: no-store\r\n"
        << "Connection: close\r\n"
        << extra_headers
        << "\r\n";
    std::string h = hdr.str();
    send_all(s, h.c_str(), h.size());
    if (body && body_len > 0) {
        send_all(s, reinterpret_cast<const char *>(body), body_len);
    }
}

static std::string json_escape(const std::string &s) {
    std::string out;
    out.reserve(s.size() + 4);
    for (char c : s) {
        if (c == '"' || c == '\\') { out.push_back('\\'); out.push_back(c); }
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else out.push_back(c);
    }
    return out;
}

static void handle_client(SOCKET client) {
    char reqbuf[2048];
    int n = recv(client, reqbuf, sizeof(reqbuf) - 1, 0);
    if (n <= 0) {
        closesocket(client);
        return;
    }
    reqbuf[n] = '\0';

    char method[16] = {0}, target[256] = {0};
    sscanf(reqbuf, "%15s %255s", method, target);

    if (strcmp(method, "OPTIONS") == 0) {
        send_http_response(client, 204, "No Content", "text/plain", "", "", 0);
        closesocket(client);
        return;
    }

    std::string path(target);
    std::string query;
    size_t qpos = path.find('?');
    if (qpos != std::string::npos) {
        query = path.substr(qpos + 1);
        path = path.substr(0, qpos);
    }

    if (path == "/api/status") {
        std::string body;
        {
            std::lock_guard<std::mutex> lk(g_state.info_mtx);
            std::lock_guard<std::mutex> lkd(g_state.depth.mtx);
            std::lock_guard<std::mutex> lki(g_state.ir.mtx);
            std::lock_guard<std::mutex> lkc(g_state.color.mtx);

            std::ostringstream js;
            js << "{"
               << "\"connected\":" << (g_state.connected ? "true" : "false") << ","
               << "\"paused\":" << (g_paused.load() ? "true" : "false") << ","
               << "\"name\":\"" << json_escape(g_state.name) << "\","
               << "\"serial\":\"" << json_escape(g_state.serial) << "\","
               << "\"firmware\":\"" << json_escape(g_state.firmware) << "\","
               << "\"vid\":\"0x" << std::hex << g_state.vid << "\","
               << "\"pid\":\"0x" << std::hex << g_state.pid << std::dec << "\","
               << "\"laserSupported\":" << (g_state.laser_supported ? "true" : "false") << ","
               << "\"laserOn\":" << (g_state.laser_on ? "true" : "false") << ","
               << "\"error\":\"" << json_escape(g_state.last_error) << "\","
               << "\"depth\":{\"enabled\":" << (g_state.has_depth ? "true" : "false")
               << ",\"width\":" << g_state.depth.width
               << ",\"height\":" << g_state.depth.height
               << ",\"scale\":" << g_state.depth.scale
               << ",\"fps\":" << g_state.depth.fps
               << ",\"frameIndex\":" << g_state.depth.index
               << ",\"fx\":" << g_state.depth_fx
               << ",\"fy\":" << g_state.depth_fy
               << ",\"cx\":" << g_state.depth_cx
               << ",\"cy\":" << g_state.depth_cy << "},"
               << "\"ir\":{\"enabled\":" << (g_state.has_ir ? "true" : "false")
               << ",\"width\":" << g_state.ir.width
               << ",\"height\":" << g_state.ir.height
               << ",\"format\":\"" << g_state.ir.format << "\""
               << ",\"fps\":" << g_state.ir.fps
               << ",\"frameIndex\":" << g_state.ir.index << "},"
               << "\"color\":{\"enabled\":" << (g_state.has_color ? "true" : "false")
               << ",\"width\":" << g_state.color.width
               << ",\"height\":" << g_state.color.height
               << ",\"format\":\"" << g_state.color.format << "\""
               << ",\"fps\":" << g_state.color.fps
               << ",\"frameIndex\":" << g_state.color.index << "}"
               << "}";
            body = js.str();
        }
        send_http_response(client, 200, "OK", "application/json; charset=utf-8", "", body.data(), body.size());
    } else if (path == "/api/depth" || path == "/api/ir" || path == "/api/color") {
        FrameBuf *fb = (path == "/api/depth") ? &g_state.depth
                     : (path == "/api/ir")    ? &g_state.ir
                                              : &g_state.color;
        std::vector<uint8_t> copy;
        std::ostringstream hdr;
        {
            std::lock_guard<std::mutex> lk(fb->mtx);
            if (fb->data.empty() || fb->width == 0 || fb->height == 0) {
                send_http_response(client, 204, "No Content", "application/octet-stream", "", "", 0);
                closesocket(client);
                return;
            }
            copy = fb->data;
            hdr << "X-Width: " << fb->width << "\r\n"
                << "X-Height: " << fb->height << "\r\n"
                << "X-Scale: " << fb->scale << "\r\n"
                << "X-Fps: " << fb->fps << "\r\n"
                << "X-Frame-Index: " << fb->index << "\r\n"
                << "X-Format: " << fb->format << "\r\n";
        }
        const char *ctype = (path == "/api/color" && fb->format == "mjpg")
                          ? "image/jpeg"
                          : "application/octet-stream";
        send_http_response(client, 200, "OK", ctype, hdr.str(), copy.data(), copy.size());
    } else if (path == "/api/pause") {
        g_paused.store(true);
        // Wait up to 3s for capture thread to release pipeline completely
        for (int i = 0; i < 30; ++i) {
            std::lock_guard<std::mutex> lk(g_state.dev_mtx);
            if (!g_state.pipe) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        const char *body = "{\"ok\":true,\"paused\":true}";
        send_http_response(client, 200, "OK", "application/json", "", body, strlen(body));
    } else if (path == "/api/resume") {
        g_paused.store(false);
        // Wait up to 4s for pipeline to restart
        for (int i = 0; i < 40; ++i) {
            {
                std::lock_guard<std::mutex> lk(g_state.info_mtx);
                if (g_state.connected) break;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        bool ok = false;
        {
            std::lock_guard<std::mutex> lk(g_state.info_mtx);
            ok = g_state.connected;
        }
        const char *body = ok ? "{\"ok\":true,\"paused\":false}" : "{\"ok\":false,\"paused\":false}";
        send_http_response(client, ok ? 200 : 500, ok ? "OK" : "Internal Server Error", "application/json", "", body, strlen(body));
    } else if (path == "/api/laser") {
        bool on = (query.find("on=1") != std::string::npos || query.find("on=true") != std::string::npos);
        bool ok = false;
        {
            std::lock_guard<std::mutex> lk(g_state.dev_mtx);
            if (g_state.dev && g_state.laser_supported) {
                ob_error *err = nullptr;
                ob_device_set_bool_property(g_state.dev, OB_PROP_LASER_BOOL, on, &err);
                if (!check_ob_err(err, "set_laser")) {
                    g_state.laser_on = on;
                    ok = true;
                }
            }
        }
        std::string body = ok ? (on ? "{\"ok\":true,\"laserOn\":true}" : "{\"ok\":true,\"laserOn\":false}")
                              : "{\"ok\":false}";
        send_http_response(client, ok ? 200 : 400, ok ? "OK" : "Bad Request", "application/json", "", body.data(), body.size());
    } else if (path == "/api/mirror") {
        bool on = (query.find("on=1") != std::string::npos || query.find("on=true") != std::string::npos);
        ob_property_id prop = OB_PROP_DEPTH_MIRROR_BOOL;
        if (query.find("stream=ir") != std::string::npos) prop = OB_PROP_IR_MIRROR_BOOL;
        else if (query.find("stream=color") != std::string::npos) prop = OB_PROP_COLOR_MIRROR_BOOL;
        bool ok = false;
        {
            std::lock_guard<std::mutex> lk(g_state.dev_mtx);
            if (g_state.dev) {
                ob_error *err = nullptr;
                ob_device_set_bool_property(g_state.dev, prop, on, &err);
                ok = !check_ob_err(err, "set_mirror");
            }
        }
        std::string body = ok ? "{\"ok\":true}" : "{\"ok\":false}";
        send_http_response(client, ok ? 200 : 400, ok ? "OK" : "Bad Request", "application/json", "", body.data(), body.size());
    } else {
        const char *msg = "Not Found";
        send_http_response(client, 404, "Not Found", "text/plain", "", msg, strlen(msg));
    }

    closesocket(client);
}

int main(int argc, char **argv) {
    int port = 8081;
    if (argc >= 2) port = atoi(argv[1]);
    if (port <= 0 || port > 65535) port = 8081;

    signal(SIGINT, handle_sigint);
    signal(SIGTERM, handle_sigint);
    SetConsoleCtrlHandler(handle_console_ctrl, TRUE);

    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        fprintf(stderr, "[BRIDGE] WSAStartup failed.\n");
        return 1;
    }

    SOCKET server = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (server == INVALID_SOCKET) {
        fprintf(stderr, "[BRIDGE] socket() failed.\n");
        WSACleanup();
        return 1;
    }

    int opt = 1;
    setsockopt(server, SOL_SOCKET, SO_REUSEADDR, (const char *)&opt, sizeof(opt));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons((u_short)port);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (bind(server, (sockaddr *)&addr, sizeof(addr)) == SOCKET_ERROR) {
        fprintf(stderr, "[BRIDGE] bind(127.0.0.1:%d) failed.\n", port);
        closesocket(server);
        WSACleanup();
        return 1;
    }

    if (listen(server, 16) == SOCKET_ERROR) {
        fprintf(stderr, "[BRIDGE] listen() failed.\n");
        closesocket(server);
        WSACleanup();
        return 1;
    }

    printf("==============================================\n");
    printf(" OrbbecSDK HTTP Bridge listening on\n");
    printf(" http://127.0.0.1:%d/api/status\n", port);
    printf(" Press Ctrl+C to stop.\n");
    printf("==============================================\n");
    fflush(stdout);

    std::thread cap_thread(capture_thread_func);

    while (g_running.load()) {
        fd_set rfds;
        FD_ZERO(&rfds);
        FD_SET(server, &rfds);
        timeval tv{0, 200000}; // 200ms
        int r = select(0, &rfds, nullptr, nullptr, &tv);
        if (r > 0 && FD_ISSET(server, &rfds)) {
            SOCKET client = accept(server, nullptr, nullptr);
            if (client != INVALID_SOCKET) {
                std::thread(handle_client, client).detach();
            }
        }
    }

    closesocket(server);
    if (cap_thread.joinable()) cap_thread.join();
    WSACleanup();
    printf("[BRIDGE] Stopped cleanly.\n");
    return 0;
}
