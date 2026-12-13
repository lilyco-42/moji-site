// ZIP STORE for already compressed comic pages. One scratch page at a time.
typedef unsigned int u32;
static unsigned char page[16 * 1024 * 1024];
static u32 table[256];
unsigned char *buffer(void) {
    for (u32 i=0;i<256;i++) {
        u32 c=i;
        for (int j=0;j<8;j++) c=(c>>1)^((c&1)?0xedb88320u:0);
        table[i]=c;
    }
    return page;
}
u32 checksum(u32 n) {
    if (n>sizeof page) __builtin_trap();
    u32 c=~0u;
    for(u32 i=0;i<n;i++) c=table[(c^page[i])&255]^(c>>8);
    return ~c;
}
