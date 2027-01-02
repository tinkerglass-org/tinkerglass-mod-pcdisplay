// SPDX-License-Identifier: AGPL-3.0-or-later
/* Render the waiting card as one raw BGRA frame for gen_waiting.sh. */
#include <stdio.h>
#include <stdlib.h>

#include "tg_ui.h"

int main(int argc, char **argv) {
    const int back = argc > 1 && atoi(argv[1]);
    tg_ui *ui = tg_ui_open_canvas("pcdisplay-waiting");
    if (!ui) {
        fprintf(stderr, "cannot open waiting card canvas\n");
        return 1;
    }

    tg_ui_gradient(ui, 0xff000000u, 0xff000000u);
    const int w = 1040, h = 420, x = (TG_UI_W - w) / 2, y = (TG_UI_H - h) / 2;
    const int pad = 56, step = 66;
    uint32_t text = tg_ui_color(ui, TG_PAL_TEXT), muted = tg_ui_color(ui, TG_PAL_MUTED);
    uint32_t accent = tg_ui_color(ui, TG_PAL_ACCENT);
    tg_ui_rect(ui, x, y, w, h, 34, tg_ui_color(ui, TG_PAL_CARD));
    tg_ui_outline(ui, x, y, w, h, 34, 3, tg_ui_color(ui, TG_PAL_CARD_EDGE));

    int cy = y + 40;
    tg_ui_text(ui, TG_FONT_TITLE, x + pad, cy, "PC Display is ready", text);
    cy += tg_ui_line_height(ui, TG_FONT_TITLE) + 26;
    const char *steps[] = {
        "Connect the goggles to your computer with USB",
        "Open PC Display in the tinkerglass app",
        "Start streaming your screen",
    };
    for (int i = 0; i < 3; i++) {
        char number[2] = { (char)('1' + i), 0 };
        int d = 44, cx = x + pad, ty = cy + i * step;
        tg_ui_rect(ui, cx, ty, d, d, d / 2, accent);
        tg_ui_text(ui, TG_FONT_STRONG, cx + (d - tg_ui_text_width(ui, TG_FONT_STRONG, number)) / 2,
                   ty + (d - tg_ui_line_height(ui, TG_FONT_STRONG)) / 2, number, tg_ui_color(ui, TG_PAL_ACCENT_INK));
        tg_ui_text(ui, TG_FONT_BODY, cx + d + 24, ty + (d - tg_ui_line_height(ui, TG_FONT_BODY)) / 2, steps[i], text);
    }
    if (back) tg_ui_text(ui, TG_FONT_SMALL, x + pad, cy + 3 * step + 10, "Press Back to exit.", muted);

    size_t pixels = (size_t)TG_UI_W * TG_UI_H;
    int ok = fwrite(tg_ui_pixels(ui), sizeof(uint32_t), pixels, stdout) == pixels && fflush(stdout) == 0;
    tg_ui_close(ui);
    if (!ok) fprintf(stderr, "cannot write waiting card frame\n");
    return ok ? 0 : 1;
}
