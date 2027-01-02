/*
 * pcdisplay — the PC Display row in the stock Select Aircraft menu (Goggles 3, fw 01.00.1600,
 * and Goggles N3, 01.00.1500, where the offsets below are the same; the class map is in mods/analog/RE-aircraft-switch.md).
 *
 * The list's menu data source answers Size and At(row); a press reaches the radio group's setter
 * OnSetToSetUavType(index), and the dialog's Switch button commits the pending row in onCommit. All
 * four are exported and bound by symbol in the class vtable and the GOT, so wrappers of the same
 * names take their place (aircraft_list wraps At, analog's stock_ui.c wraps onCommit, the same way):
 *
 *   Size   stock count + 1
 *   At     the extra index returns a copy of a stock tile, "PC Display"
 *   setter the extra index starts the bridge through core.menu's launch request and closes the menus
 *   commit the extra index is never committed as an aircraft: analog, while it is on, switches to a
 *          pressed row without the dialog, and that reaches onCommit with our index
 *
 * Every other call goes to the next definition. The radio mark (OnGet) is not touched, so the aircraft
 * stays selected: pressing the row starts a program, it does not switch the aircraft.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "tg.h"
#include "tg_request.h"
#include "tg_sym.h"

TG_MOD("pcdisplay");

#define EXPORT __attribute__((visibility("default")))
#define ROW_TITLE "PC Display"

/* MxBindableMenuItemData */
#define TILE_VALUE 32    /* MxBindableMenuItemIndexedImageValue (picture) */
#define TILE_TITLE 128
#define TILE_IDENT 136   /* accessibility id */
#define TILE_TYPE  144
#define TILE_TYPE_UAV_SWITCH 0x17
/* DuStatusMenuUavSwitchDataSource: what onCommit switches to */
#define UAV_PENDING 0x234

#define TILE_W 200       /* of DuStatusMenuUavSwitchIndexedImageMenuItem's image */
#define TILE_H 120

typedef struct { void *obj; void *fn; } slot_t;   /* EW slot, by value */

typedef int   (*size_fn)(void *ds);
typedef void *(*at_fn)(void *ds, int index);
typedef void  (*set_fn)(void *self, int index);
typedef void  (*commit_fn)(void *self, void *box);

static const tg_host *H;
static int g_active;                 /* tg_mod_init ran: this is dji_glasses, not one of its children */
static int g_state;                  /* 0 not looked up, 1 ready, -1 something is missing */
static int g_row = -1;               /* index of our row last handed to the menu */
static char g_launch[192];
static size_fn g_size;
static at_fn g_at;
static set_fn g_set;
static commit_fn g_commit;

static struct {
    void *dismiss, *value_class, *res_bmp;
    void *(*new_str)(const char *);
    void *(*share_str)(void *);
    void *(*new_obj)(const void *cls, long arg);
    void *(*copy_tile)(void *tile);
    void (*post)(slot_t slot, void *sender);
    void (*set_bitmap)(void *value, void *bitmap);
    void *(*create_bmp)(int, uint64_t, uint64_t, int);
    void *(*lock_bmp)(void *, int, int, uint64_t, int, int);
    void (*unlock_bmp)(void *);
} U;

static unsigned char g_icon[TILE_W * TILE_H * 4];
static int g_icon_ok;

/* The wrappers are preloaded into dji_glasses' children too, where nothing ran: resolve the next
 * definition lazily. Not with dlsym: the Goggles N3 loads the UI library RTLD_LOCAL, out of its reach,
 * and the list would be empty. The anchor must lie in this library: the address of an exported wrapper
 * is the first definition loaded, which may be another module's. */
#define REAL(var, name) (var ? var : (var = (__typeof__(var))tg_sym_next(name, (const void *)&g_active)))

static uint64_t xy(int x, int y) { return (uint32_t)x | (uint64_t)(uint32_t)y << 32; }

/* NC01: size, RGBA; into the middle, as the UI's premultiplied BGRA */
static void icon_load(void)
{
    static unsigned char line[TILE_W * 4];
    unsigned char h[12];
    char p[256];
    H->path(TG_PATH_KIND_FILES, NULL, p, (int)sizeof p - 24);
    strcat(p, "/assets/tile.rgba");
    int fd = open(p, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return;
    if (read(fd, h, 12) == 12 && !memcmp(h, "NC01", 4)) {
        const int w = h[4] | h[5] << 8, n = h[8] | h[9] << 8, x0 = (TILE_W - w) / 2, y0 = (TILE_H - n) / 2;
        g_icon_ok = w > 0 && n > 0 && w <= TILE_W && n <= TILE_H;
        for (int y = 0; g_icon_ok && y < n; y++) {
            if (read(fd, line, (size_t)w * 4) != w * 4) { g_icon_ok = 0; break; }
            for (int x = 0; x < w; x++) {
                unsigned char *d = g_icon + ((y0 + y) * TILE_W + x0 + x) * 4;
                const unsigned a = line[4 * x + 3];
                for (int c = 0; c < 3; c++) d[c] = (unsigned char)((line[4 * x + 2 - c] * a + 127) / 255);
                d[3] = (unsigned char)a;
            }
        }
    }
    close(fd);
}

static void *make_icon(void)
{
    if (!g_icon_ok) return NULL;
    unsigned char *raw = U.create_bmp(0, xy(TILE_W, TILE_H), 0, 1);
    unsigned char *lk = raw ? U.lock_bmp(raw, 0, 0, xy(TILE_W, TILE_H), 0, 1) : NULL;
    if (!lk) return NULL;
    unsigned char *px = *(unsigned char **)lk;
    const int dx = *(int *)(lk + 8), dy = *(int *)(lk + 12), ok = px && dx == 4 && dy >= TILE_W * 4;
    for (int y = 0; ok && y < TILE_H; y++) memcpy(px + (long)y * dy, g_icon + y * TILE_W * 4, TILE_W * 4);
    U.unlock_bmp(lk);
    unsigned char *o = ok ? U.new_obj(U.res_bmp, 0) : NULL;
    if (!o) return NULL;
    *(void **)(o + 40) = raw;           /* a ResourcesBitmap around it, as core.menu does for its icons */
    memcpy(o + 48, raw + 12, 4);
    memcpy(o + 52, raw + 20, 4);
    memcpy(o + 56, raw + 4, 8);
    o[65] = 1;
    return o;
}

/* Called from the UI thread, where libew_gls.so is loaded, on the first Size */
static int ready(void)
{
    if (!g_active) return 0;
    if (g_state) return g_state > 0;
    int ok = 1;
#define S(field, name) (ok &= (*(void **)&U.field = tg_sym(name)) != NULL)
    S(dismiss, "DuStatusMenuUavSwitchDataSource_DismissCurrentMenu");
    S(value_class, "__vmt_MxBindableMenuItemIndexedImageValue");
    S(res_bmp, "__vmt_ResourcesBitmap");
    S(new_str, "EwNewStringAnsi");
    S(share_str, "EwShareString");
    S(new_obj, "EwNewObjectIndirect");
    S(copy_tile, "MxBindableMenuItemData_CreateCopy");
    S(post, "EwPostSignal");
    S(create_bmp, "EwCreateBitmap");
    S(lock_bmp, "EwLockBitmap");
    S(unlock_bmp, "EwUnlockBitmap");
#undef S
    U.set_bitmap = tg_sym("MxBindableMenuItemIndexedImageValue_OnSetBitmap");   /* optional: the picture */
    ok &= REAL(g_size, "DuStatusMenuUavSwitchItemMenuDataSource_Size") != NULL;
    ok &= REAL(g_at, "DuStatusMenuUavSwitchItemMenuDataSource_At") != NULL;
    ok &= REAL(g_set, "DuStatusMenuUavSwitchDataSource_OnSetToSetUavType") != NULL;
    ok &= REAL(g_commit, "DuStatusMenuUavSwitchDataSource_onCommit") != NULL;
    if (ok) icon_load();
    TG_LOG(H, ok ? TG_INFO : TG_WARN, ok ? "PC Display added to Select Aircraft" : "no PC Display row: DJI's list not found");
    __atomic_store_n(&g_state, ok ? 1 : -1, __ATOMIC_RELEASE);
    return ok;
}

/* Built anew for every list: EW garbage-collects strings and objects that no live object refers to,
 * so none may be cached here. The first aircraft tile is the template: another mod may leave rows out
 * (NULL), so row 0 may have none. */
static void *make_tile(void *ds)
{
    char *stock = NULL;
    for (int i = 0, n = g_size(ds); i < n && !stock; i++) {
        char *t = g_at(ds, i);
        if (t && *(int32_t *)(t + TILE_TYPE) == TILE_TYPE_UAV_SWITCH) stock = t;
    }
    if (!stock) return NULL;
    void *title = U.new_str(ROW_TITLE);
    void *value = U.new_obj(U.value_class, 0);
    void *icon = value && U.set_bitmap ? make_icon() : NULL;
    if (icon) U.set_bitmap(value, icon);
    char *tile = title && value ? U.copy_tile(stock) : NULL;
    if (!tile) return NULL;
    title = U.share_str(title);
    *(void **)(tile + TILE_TITLE) = title;
    *(void **)(tile + TILE_IDENT) = title;
    *(void **)(tile + TILE_VALUE) = value;
    return tile;
}

/* Our row is index n, after the stock table. Indices stay table indices when another mod leaves rows
 * out: the radio group numbers rows by At's index, skipped ones counted (checked with aircraft_list). */
EXPORT int DuStatusMenuUavSwitchItemMenuDataSource_Size(void *ds)
{
    if (!REAL(g_size, "DuStatusMenuUavSwitchItemMenuDataSource_Size")) return 0;
    int n = g_size(ds);
    return ready() && n > 0 ? n + 1 : n;
}

EXPORT void *DuStatusMenuUavSwitchItemMenuDataSource_At(void *ds, int index)
{
    if (!REAL(g_at, "DuStatusMenuUavSwitchItemMenuDataSource_At")) return NULL;
    if (!ready() || index != g_size(ds)) return g_at(ds, index);
    void *tile = make_tile(ds);
    g_row = tile ? index : -1;
    if (!tile) TG_LOG(H, TG_INFO, "no PC Display row: tile not built");
    return tile;                     /* the radio group skips NULL */
}

static int is_ours(int index) { return __atomic_load_n(&g_row, __ATOMIC_RELAXED) == index && index >= 0; }

EXPORT void DuStatusMenuUavSwitchDataSource_OnSetToSetUavType(void *self, int index)
{
    if (!REAL(g_set, "DuStatusMenuUavSwitchDataSource_OnSetToSetUavType")) return;
    if (!ready() || !is_ours(index)) { g_set(self, index); return; }
    char path[TG_REQUEST_PATH];
    if (tg_request_put(g_launch, "pcdisplay", "pcdisplay\n", 10, path, sizeof path) != 0) {
        TG_LOG(H, TG_WARN, "PC Display pressed, but the launch request cannot be written");
        return;                      /* the menu stays open and nothing pretends it started */
    }
    TG_LOG(H, TG_INFO, "PC Display -> launch request");
    /* Posted, not called: the pressed row is still on the stack. */
    U.post((slot_t){ self, U.dismiss }, self);
}

EXPORT void DuStatusMenuUavSwitchDataSource_onCommit(void *self, void *box)
{
    if (!REAL(g_commit, "DuStatusMenuUavSwitchDataSource_onCommit")) return;
    if (ready() && is_ours(*(int32_t *)((char *)self + UAV_PENDING))) return;   /* not an aircraft */
    g_commit(self, box);
}

EXPORT int tg_mod_init(const tg_host *host)
{
    H = host;
    snprintf(g_launch, sizeof g_launch, "%s/%s", TG_PATH_RUN, TG_FILE_LAUNCH);
    __atomic_store_n(&g_active, 1, __ATOMIC_RELEASE);
    return 0;
}
