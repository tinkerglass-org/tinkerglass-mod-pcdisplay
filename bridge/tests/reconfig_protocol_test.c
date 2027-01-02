// SPDX-License-Identifier: AGPL-3.0-or-later
/* The reconnect case uses a menu-style bridge that survives a disconnect. */
#include "wire_test_helpers.h"
#include "tg_stream.h"
#include <arpa/inet.h>
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

static void video(int fd, uint64_t pts, uint8_t codec, int key) {
    uint8_t au = 1;
    test_bytes bytes = { &au, 1, 1 };
    eyepiece_rpc_v1_Video message = eyepiece_rpc_v1_Video_init_zero;
    message.pts_us = pts;
    message.codec = codec;
    message.key = key != 0;
    message.access_unit.funcs.encode = test_encode_bytes;
    message.access_unit.arg = &bytes;
    test_send(fd, eyepiece_rpc_v1_Envelope_video_tag, eyepiece_rpc_v1_Video_fields, &message);
}

static void configure(int fd, const char *id, const eyepiece_rpc_v1_Configure *request, uint32_t status) {
    eyepiece_rpc_v1_Acknowledgement ack = eyepiece_rpc_v1_Acknowledgement_init_zero;
    test_send_id(fd, eyepiece_rpc_v1_Envelope_configure_tag, eyepiece_rpc_v1_Configure_fields, request, id);
    test_receive_id(fd, eyepiece_rpc_v1_Envelope_configure_ack_tag, eyepiece_rpc_v1_Acknowledgement_fields, &ack, id);
    assert(ack.status == status);
}

static void pane_alpha(int fd, const char *id, uint32_t value, uint32_t status) {
    eyepiece_rpc_v1_PaneAlpha alpha = { value };
    eyepiece_rpc_v1_Acknowledgement ack = eyepiece_rpc_v1_Acknowledgement_init_zero;
    test_send_id(fd, eyepiece_rpc_v1_Envelope_pane_alpha_tag, eyepiece_rpc_v1_PaneAlpha_fields, &alpha, id);
    test_receive_id(fd, eyepiece_rpc_v1_Envelope_pane_alpha_ack_tag, eyepiece_rpc_v1_Acknowledgement_fields, &ack, id);
    assert(ack.status == status);
}

static void shown(int fd, uint64_t pts, uint8_t codec, int key) {
    eyepiece_rpc_v1_Frame frame = eyepiece_rpc_v1_Frame_init_zero;
    video(fd, pts, codec, key);
    test_receive(fd, eyepiece_rpc_v1_Envelope_frame_tag, eyepiece_rpc_v1_Frame_fields, &frame);
    assert(frame.pts_us == pts);
}

static int connect_client(const char *port, int panes) {
    int fd = socket(!port ? AF_UNIX : AF_INET, SOCK_STREAM, 0);
    assert(fd >= 0);
    struct timeval timeout = { 10, 0 };
    assert(setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout)) == 0);
    if (!port) {
        struct sockaddr_un addr = { .sun_family = AF_UNIX };
        assert(tg_stream_path("pcdisplay", addr.sun_path, sizeof addr.sun_path) == 0);
        assert(connect(fd, (struct sockaddr *)&addr, sizeof(addr)) == 0);
    } else {
        struct sockaddr_in addr = { .sin_family = AF_INET, .sin_port = htons((uint16_t)atoi(port)) };
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        assert(connect(fd, (struct sockaddr *)&addr, sizeof(addr)) == 0);
    }
    eyepiece_rpc_v1_Info info = eyepiece_rpc_v1_Info_init_zero;
    test_receive(fd, eyepiece_rpc_v1_Envelope_info_tag, eyepiece_rpc_v1_Info_fields, &info);
    assert(info.version == EP_VERSION);
    assert(!!(info.flags & eyepiece_rpc_v1_BridgeCapability_CAPABILITY_RECONFIG) == panes);
    assert(!!(info.flags & eyepiece_rpc_v1_BridgeCapability_CAPABILITY_PANE_ALPHA) == panes);
    return fd;
}

/* A closing bridge may still deliver log records, but no frame or acknowledgement. */
static void expect_end(int fd) {
    for (;;) {
        uint32_t length;
        ssize_t n = recv(fd, &length, sizeof length, MSG_WAITALL);
        if (!n) return;
        assert(n == sizeof length);
        length = ntohl(length);
        uint8_t bytes[4200];
        assert(length && length <= sizeof bytes);
        test_read_all(fd, bytes, length);
        eyepiece_rpc_v1_Envelope packet = eyepiece_rpc_v1_Envelope_init_zero;
        pb_istream_t in = pb_istream_from_buffer(bytes, length);
        assert(pb_decode(&in, eyepiece_rpc_v1_Envelope_fields, &packet));
        assert(packet.which_message == eyepiece_rpc_v1_Envelope_log_tag);
    }
}

static void reconnect(void) {
    const eyepiece_rpc_v1_Configure panel = {
        eyepiece_rpc_v1_Codec_CODEC_H264, eyepiece_rpc_v1_StreamLayout_LAYOUT_MONO, false, {0} };
    int fd = connect_client(NULL, 0);
    configure(fd, "1", &panel, EP_CONFIGURE_READY);
    shown(fd, 100, panel.codec, 1);
    /* A cable disconnect can split a length prefix. The next client starts from Info. */
    uint32_t length = htonl(20);
    test_write_all(fd, &length, 2);
    close(fd);

    fd = connect_client(NULL, 0);
    /* A complete header can also leave the bridge waiting for a partial body. */
    configure(fd, "1", &panel, EP_CONFIGURE_READY);
    test_write_all(fd, &length, sizeof length);
    const uint8_t partial[] = { 0x0a, 0x03, '1' };
    test_write_all(fd, partial, sizeof partial);
    close(fd);

    fd = connect_client(NULL, 0);
    video(fd, 101, panel.codec, 1);
    expect_end(fd);  /* must configure again */
    close(fd);

    fd = connect_client(NULL, 0);
    configure(fd, "1", &panel, EP_CONFIGURE_READY);
    video(fd, 102, panel.codec, 0);
    shown(fd, 103, panel.codec, 1);
    eyepiece_rpc_v1_Control quit = eyepiece_rpc_v1_Control_init_zero;
    quit.operation = eyepiece_rpc_v1_ControlOperation_CONTROL_QUIT;
    test_send(fd, eyepiece_rpc_v1_Envelope_control_tag, eyepiece_rpc_v1_Control_fields, &quit);
    expect_end(fd);
    close(fd);
    puts("link reconnect passed");
}

int main(int argc, char **argv) {
    assert(argc == 1 || argc == 2);
    if (argc == 2 && !strcmp(argv[1], "reconnect")) {
        reconnect();
        return 0;
    }
    int fd = connect_client(argc == 1 ? NULL : argv[1], 1);

    /* There is no pane to apply opacity to before the first Configure. */
    pane_alpha(fd, "5", 128, 2);

    eyepiece_rpc_v1_Configure opaque = {
        eyepiece_rpc_v1_Codec_CODEC_H264, eyepiece_rpc_v1_StreamLayout_LAYOUT_MONO, true,
        { 100, 50, 640, 480, eyepiece_rpc_v1_PaneFormat_PANE_OPAQUE_BGRA } };
    configure(fd, "6", &opaque, EP_CONFIGURE_READY);
    pane_alpha(fd, "7", 128, 0);
    pane_alpha(fd, "8", 256, 1);
    shown(fd, 1, eyepiece_rpc_v1_Codec_CODEC_H264, 1);

    /* Invalid requests are acknowledged and leave the active stream untouched. */
    eyepiece_rpc_v1_Configure invalid = opaque;
    invalid.pane.x = 1800;
    configure(fd, "9", &invalid, EP_CONFIGURE_INVALID);
    invalid = opaque;
    invalid.codec = 2;
    configure(fd, "10", &invalid, EP_CONFIGURE_INVALID);
    invalid = opaque;
    invalid.layout = eyepiece_rpc_v1_StreamLayout_LAYOUT_SBS;
    configure(fd, "11", &invalid, EP_CONFIGURE_INVALID);
    invalid = opaque;
    invalid.pane.format = eyepiece_rpc_v1_PaneFormat_PANE_FORMAT_UNSPECIFIED;
    configure(fd, "12", &invalid, EP_CONFIGURE_INVALID);
    shown(fd, 2, eyepiece_rpc_v1_Codec_CODEC_H264, 1);

    /* Replacing the stream: new shape, HEVC; video waits for a keyframe. */
    eyepiece_rpc_v1_Configure packed = {
        eyepiece_rpc_v1_Codec_CODEC_HEVC, eyepiece_rpc_v1_StreamLayout_LAYOUT_MONO, true,
        { 300, 200, 320, 240, eyepiece_rpc_v1_PaneFormat_PANE_BGRA } };
    configure(fd, "13", &packed, EP_CONFIGURE_READY);
    pane_alpha(fd, "14", 255, 0);
    video(fd, 3, eyepiece_rpc_v1_Codec_CODEC_HEVC, 0);
    shown(fd, 4, eyepiece_rpc_v1_Codec_CODEC_HEVC, 1);

    /* Repeating the configuration only asks for a keyframe; moving the pane keeps the decoder. */
    configure(fd, "15", &packed, EP_CONFIGURE_READY);
    video(fd, 5, eyepiece_rpc_v1_Codec_CODEC_HEVC, 0);
    packed.pane.x = 1000;
    configure(fd, "16", &packed, EP_CONFIGURE_READY);
    shown(fd, 6, eyepiece_rpc_v1_Codec_CODEC_HEVC, 1);

    /* Dropping the pane selects the full-panel plane; stereo is not available here. */
    eyepiece_rpc_v1_Configure panel = {
        eyepiece_rpc_v1_Codec_CODEC_H264, eyepiece_rpc_v1_StreamLayout_LAYOUT_MONO, false, {0} };
    configure(fd, "17", &panel, EP_CONFIGURE_READY);
    pane_alpha(fd, "18", 255, 2);
    shown(fd, 7, eyepiece_rpc_v1_Codec_CODEC_H264, 1);
    eyepiece_rpc_v1_Configure stereo = panel;
    stereo.layout = eyepiece_rpc_v1_StreamLayout_LAYOUT_SBS;
    configure(fd, "19", &stereo, EP_CONFIGURE_UNSUPPORTED);
    shown(fd, 8, eyepiece_rpc_v1_Codec_CODEC_H264, 1);

    /* And back to a pane; the earlier opacity request survives the transitions. */
    configure(fd, "20", &opaque, EP_CONFIGURE_READY);
    pane_alpha(fd, "21", 64, 0);
    shown(fd, 9, eyepiece_rpc_v1_Codec_CODEC_H264, 1);
    close(fd);
    puts("configuration protocol passed");
    return 0;
}
