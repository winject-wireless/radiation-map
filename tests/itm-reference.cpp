// Prints tests/itm-reference.json with the official Longley-Rice code.
//   git clone https://github.com/NTIA/itm && cd itm && git checkout 62168e6
//   sed -i 's/\r$//; s#\.\.\\include\\#../include/#; s/__declspec(dllexport)//' src/*.cpp include/itm.h
//   g++ -I include -o reference <this file> src/*.cpp && ./reference > <repository>/tests/itm-reference.json
#include "itm.h"
#include <cmath>
#include <cstdio>
struct Case {
    double h1, h2, mhz, N0, epsilon, sigma;
    int vertical, n;
    double spacing, base, height, waves;  // the terrain, as in itm.test.mjs
};
int main() {
    const Case cases[] = {
        {10, 10, 915, 301, 22, 0.003, 1, 400, 25, 50, 0, 1},
        {30, 5, 433, 320, 22, 0.003, 1, 300, 30, 20, 25, 3.3},
        {2, 2, 2400, 301, 15, 0.005, 0, 200, 10, 5, 8, 5.1},
        {5, 5, 915, 301, 22, 0.003, 1, 1000, 68, 40, 900, 0.9},
        {20, 3, 868, 340, 22, 0.003, 1, 777, 41.3, 100, 350, 4.7},
        {100, 1.5, 144, 301, 15, 0.005, 1, 500, 90, 10, 200, 7.9},
        {8, 60, 5800, 310, 22, 0.003, 0, 640, 55, 300, 600, 2.4},
        {0.6, 0.6, 30, 301, 80, 5, 1, 100, 15, 0, 3, 2.2},
        {15, 15, 915, 301, 22, 0.003, 1, 1500, 100, 0, 30, 6.5},
        {50, 200, 450, 360, 22, 0.003, 1, 2000, 120, 200, 500, 11.3},
        {2, 900, 1300, 280, 22, 0.003, 1, 250, 60, 10, 150, 3.9},
        {4, 6, 915, 301, 22, 0.003, 1, 6, 400, 10, 90, 0.8},
    };
    const char *modes[] = {"", "sight", "diffraction", "scatter"};
    const int count = sizeof(cases) / sizeof(Case);
    printf("[\n");
    for (int c = 0; c < count; c++) {
        const Case &x = cases[c];
        std::vector<double> pfl{double(x.n), x.spacing};
        for (int i = 0; i <= x.n; i++)
            pfl.push_back(x.base + x.height * pow(sin(3 * x.waves * i / x.n), 2) + x.height * 0.1 * sin(0.7 * i));
        double loss;
        long warnings = 0;
        IntermediateValues v{};
        const int code = ITM_P2P_TLS_Ex(x.h1, x.h2, pfl.data(), 5, x.N0, x.mhz, x.vertical, x.epsilon, x.sigma, 12, 50,
                                        50, 50, &loss, &warnings, &v);
        if (code > 1) return code;
        printf("  {\"h\": [%g, %g], \"mhz\": %g, \"epsilon\": %g, \"sigma\": %g, \"vertical\": %s, \"n\": %d, \"spacing\": %g, "
               "\"base\": %g, \"height\": %g, \"waves\": %g, \"ns\": %.12g, \"loss\": %.10g, \"mode\": \"%s\", \"unusual\": %s}%s\n",
               x.h1, x.h2, x.mhz, x.epsilon, x.sigma, x.vertical ? "true" : "false", x.n, x.spacing, x.base, x.height,
               x.waves, v.N_s, v.A_ref__db, modes[v.mode], warnings ? "true" : "false", c + 1 < count ? "," : "");
    }
    printf("]\n");
}
