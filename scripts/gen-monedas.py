"""Dibuja las monedas de la pantalla de carga (public/monedas/*.webp).

    pip install pillow numpy
    python scripts/gen-monedas.py [carpeta de salida]

Cada moneda es un relieve (borde, perlas, letras) iluminado como metal pulido. Sale dos veces, con la
luz de un lado y del otro ("a" y "b"): la app pasa de una a otra mientras se mueven y el brillo recorre
el relieve. Son diseños propios, no copias de monedas reales. Usa las letras Georgia de Windows.
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")   # ya se reparte en 4 procesos
import numpy as np
from PIL import Image, ImageDraw, ImageFont

SALIDA = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent.parent / "public" / "monedas"
FINAL = 360           # px de la imagen
SS = 2                # se dibuja más grande y se reduce, para bordes limpios
MAPA = 1600           # px del relieve
K = MAPA / 2400       # los desenfoques están medidos para 2400
ESC = MAPA / 2.1      # px por radio de moneda
GRUESO = 0.17
MUESTRAS = 20
LETRA = "C:/Windows/Fonts/georgiab.ttf"
rng = np.random.default_rng(7)


def xy(r, grados):
    a = np.radians(grados)
    return MAPA / 2 + r * ESC * np.sin(a), MAPA / 2 - r * ESC * np.cos(a)


def disco(d, r, tono):
    c, p = MAPA / 2, r * ESC
    d.ellipse([c - p, c - p, c + p, c + p], fill=tono)


def pegar_girado(capa, dibujo, r, grados):
    g = dibujo.rotate(-grados, resample=Image.BICUBIC)
    x, y = xy(r, grados)
    capa.paste(255, (int(x - g.width / 2), int(y - g.height / 2)), g)


def texto_en_arco(capa, texto, r, alto, paso):
    f = ImageFont.truetype(LETRA, int(alto * ESC))
    anchos = [f.getlength(c) / ESC / r * 57.3 + paso for c in texto]
    a = -sum(anchos) / 2
    for c, w in zip(texto, anchos):
        lado = int(alto * ESC * 2.2)
        im = Image.new("L", (lado, lado))
        ImageDraw.Draw(im).text((lado / 2, lado / 2 + alto * ESC * .36), c, font=f, fill=255, anchor="ms")
        pegar_girado(capa, im, r, a + w / 2)
        a += w


def estrella(d, x, y, r, giro=0):
    p = []
    for i in range(10):
        a = np.radians(giro + i * 36)
        q = r * ESC * (1 if i % 2 == 0 else .42)
        p.append((x + q * np.sin(a), y - q * np.cos(a)))
    d.polygon(p, fill=255)


def hoja(capa, r, grados, lado):
    n = int(.2 * ESC)
    im = Image.new("L", (n, n))
    ImageDraw.Draw(im).ellipse([n * .36, n * .08, n * .64, n * .92], fill=255)
    im = im.rotate(-lado * 62, resample=Image.BICUBIC)
    pegar_girado(capa, im, r, grados)


def blur(a, px):
    px *= K
    fy, fx = np.fft.fftfreq(a.shape[0])[:, None], np.fft.rfftfreq(a.shape[1])
    return np.fft.irfft2(np.fft.rfft2(a) * np.exp(-2 * (np.pi * px) ** 2 * (fx ** 2 + fy ** 2)), a.shape)


def relieve(tipo):
    borde = Image.new("L", (MAPA, MAPA)); d = ImageDraw.Draw(borde)
    disco(d, 1.2, 255); disco(d, .915, 0)
    det = Image.new("L", (MAPA, MAPA)); d = ImageDraw.Draw(det)
    for i in range(84):
        x, y = xy(.872, i * 360 / 84); p = .0165 * ESC
        d.ellipse([x - p, y - p, x + p, y + p], fill=255)
    if tipo == "bs":
        texto_en_arco(det, "BOLÍVARES", .705, .20, 2.4)
        for i in range(8):
            g = 180 + (i - 3.5) * 16
            estrella(d, *xy(.72, g), .058, g + 180)
    else:
        texto_en_arco(det, "DÓLARES", .705, .20, 3.4)
        for lado in (-1, 1):
            for i in range(7):
                g = 180 + lado * (9 + i * 10.5)
                hoja(det, .765, g, lado); hoja(det, .675, g + lado * 3, -lado + lado * 2.9)
        estrella(d, *xy(.72, 180), .058)
    sim = Image.new("L", (MAPA, MAPA)); d = ImageDraw.Draw(sim)
    s = "Bs" if tipo == "bs" else "$"
    f = ImageFont.truetype(LETRA, int((.78 if tipo == "bs" else 1.12) * ESC))
    c = d.textbbox((0, 0), s, font=f)
    d.text((MAPA / 2 - (c[0] + c[2]) / 2, MAPA / 2 - (c[1] + c[3]) / 2 + (.05 if tipo == "bs" else .02) * ESC), s, font=f, fill=255)

    def bisel(im, alto, px):    # lomo redondeado y no un corte recto
        a = np.asarray(im, np.float32) / 255
        dentro = np.clip(blur(a, px) * 2 - 1, 0, 1)
        return alto * (.45 * blur(a, 3) + .55 * np.sqrt(dentro + 1e-4) * blur(a, 3))
    h = bisel(borde, .050, 26) + bisel(det, .026, 9) + bisel(sim, .075, 24)
    e = (np.arange(MAPA) + .5 - MAPA / 2) / ESC
    X, Y = np.meshgrid(e, -e); R = np.hypot(X, Y)
    h -= .030 * np.clip((R - .965) / .035, 0, 1) ** 2      # el filo cae hacia el canto
    h += .035 * np.clip(R / .9, 0, 1) ** 2                 # campo apenas hundido: el reflejo no queda plano
    h = blur(h, 2.2)
    gy, gx = np.gradient(h * ESC)
    ao = np.clip(1 - 20 * np.clip(blur(h, 24) - h, 0, None) - 26 * np.clip(blur(h, 9) - h, 0, None), .16, 1)
    mate = np.clip(blur((np.asarray(det, np.float32) + np.asarray(sim, np.float32)) / 255, 3), 0, 1)
    # desgaste: rayitas finas y manchas suaves
    ray = Image.new("L", (MAPA, MAPA), 0); d = ImageDraw.Draw(ray)
    for _ in range(420):
        x, y = rng.uniform(0, MAPA, 2); a = rng.uniform(0, 6.28); l = rng.uniform(40, 330) * K
        d.line([x, y, x + l * np.cos(a), y + l * np.sin(a)], fill=int(rng.uniform(40, 170)), width=2)
    ry, rx = np.gradient(blur(np.asarray(ray, np.float32) / 255, 1.2) * K)
    man = blur(rng.normal(size=(MAPA, MAPA)), 55); man /= np.abs(man).max()
    return {k: v.astype(np.float32) for k, v in dict(nx=-gx + rx * .16, ny=gy - ry * .16, ao=ao, mate=mate, man=man).items()}


def muestra(m, x, y):
    u = np.clip(x * ESC + MAPA / 2 - .5, 0, MAPA - 2); v = np.clip(-y * ESC + MAPA / 2 - .5, 0, MAPA - 2)
    i, j = u.astype(int), v.astype(int); a, b = u - i, v - j
    return (m[j, i] * (1 - a) + m[j, i + 1] * a) * (1 - b) + (m[j + 1, i] * (1 - a) + m[j + 1, i + 1] * a) * b


def norm(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def entorno(d, lado):
    """Estudio de fotos: caja de luz grande arriba, tira lateral y los dos colores de la app en los bordes."""
    def luz(dir_, k):
        return np.exp(k * (d @ norm(np.array(dir_, np.float32)) - 1))[..., None]
    s = lado
    base = .035 + .24 * np.clip(d[..., 1:2] * .5 + .5, 0, 1) ** 1.5
    c = base * np.array([.92, 1, 1.02])
    c = c + (2.6 if s > 0 else 1.5) * luz((-.80 * s, .72, .55), 13) * np.array([1, .99, .96])
    c = c + 1.5 * luz((.85 * s, .10, .60), 22) * np.array([1, 1, 1])
    c = c + .16 * luz((.05 * s, .1, 1), 5)
    c = c + .9 * luz((-.9, -.45, .25), 7) * np.array([.30, 1, .82])
    c = c + .6 * luz((.9, -.55, .2), 7) * np.array([1, .72, .34])
    return c


def dibujar(m, metal, lado):
    n = FINAL * SS
    ax, ay = np.radians(-25), np.radians(13)     # inclinada: se ve el canto abajo
    Rx = np.array([[1, 0, 0], [0, np.cos(ax), -np.sin(ax)], [0, np.sin(ax), np.cos(ax)]])
    Ry = np.array([[np.cos(ay), 0, np.sin(ay)], [0, 1, 0], [-np.sin(ay), 0, np.cos(ay)]])
    M = Rx @ Ry
    D = 5.2; e = ((np.arange(n) + .5) / n * 2 - 1) * 1.045
    PX, PY = np.meshgrid(e, -e)
    cy = -.02
    o = M.T @ np.array([0, 0, D])
    rd = norm(np.stack([PX, PY + cy, np.full_like(PX, -D)], -1)) @ M
    t = -o[2] / rd[..., 2]; P = o + rd * t[..., None]
    cara = np.hypot(P[..., 0], P[..., 1]) <= 1
    A = rd[..., 0] ** 2 + rd[..., 1] ** 2; B = o[0] * rd[..., 0] + o[1] * rd[..., 1]
    disc = B * B - A * (o[0] ** 2 + o[1] ** 2 - 1)
    tc = (-B - np.sqrt(np.clip(disc, 0, None))) / A; C = o + rd * tc[..., None]
    canto = ~cara & (disc > 0) & (C[..., 2] <= 0) & (C[..., 2] >= -GRUESO)
    hay = cara | canto                           # de aquí en adelante, solo los píxeles de la moneda
    rd, P, C, cara = rd[hay].astype(np.float32), P[hay], C[hay], cara[hay]
    M = M.astype(np.float32); metal = metal.astype(np.float32)
    x, y = P[..., 0], P[..., 1]
    ang = np.arctan2(C[..., 1], C[..., 0]); z = C[..., 2] / GRUESO
    estria = np.cos(ang * 110); liso = np.clip((np.abs(z + .5) - .40) / .06, 0, 1)
    da = .75 * np.sin(ang * 110) * (1 - liso)
    Nc = np.stack([np.cos(ang + da), np.sin(ang + da), 1.6 * np.sign(z + .5) * liso], -1)
    Nf = np.stack([muestra(m["nx"], x, y), muestra(m["ny"], x, y), np.ones_like(x)], -1)
    N = norm(np.where(cara[..., None], Nf, Nc)).astype(np.float32)
    r = np.hypot(x, y) + 1e-6
    tang = np.stack([-y / r, x / r, np.zeros_like(x)], -1).astype(np.float32)     # brillo radial, como recién acuñada
    mate = np.where(cara, muestra(m["mate"], x, y), .5)
    man = np.where(cara, muestra(m["man"], x, y), 0)
    rug = (.075 + .10 * mate + .02 * man)[..., None].astype(np.float32)
    ancho = (.24 * (1 - .7 * mate) * cara)[..., None].astype(np.float32)
    tot = np.zeros_like(N)
    for _ in range(MUESTRAS):
        g = rng.standard_normal(N.shape, np.float32)
        giro = np.float32(rng.normal()) * ancho
        q = norm(N + g * rug + tang * giro)
        refl = rd - 2 * np.sum(rd * q, -1, keepdims=True) * q
        tot += entorno(refl @ M.T, lado)
    tot /= MUESTRAS
    ao = np.where(cara, muestra(m["ao"], x, y), (.50 + .50 * (estria * .5 + .5)) * (1 - .25 * np.clip(-z, 0, 1)))[..., None]
    f = np.clip(1 + np.sum(rd * N, -1, keepdims=True), 0, 1) ** 5
    col = tot * (metal + (1 - metal) * f)
    # en los huecos el metal se refleja a sí mismo: más oscuro y con más color
    col = col * ao * metal ** (1.1 * (1 - ao)) * (1 + .05 * man[..., None]) * (.86 + .5 * (mate * cara)[..., None])
    col = col * 1.12
    col = np.clip(col * (2.51 * col + .03) / (col * (2.43 * col + .59) + .14), 0, 1) ** (1 / 2.2)
    im = np.zeros((n, n, 4)); im[hay] = np.concatenate([col, np.ones_like(col[:, :1])], -1)
    im = im.reshape(FINAL, SS, FINAL, SS, 4).mean((1, 3))
    im[..., :3] /= np.clip(im[..., 3:], 1e-3, 1)
    return Image.fromarray((np.clip(im, 0, 1) * 255 + .5).astype(np.uint8), "RGBA")


METAL = {"bs": np.array([.80, .90, .88]), "usd": np.array([1.0, .64, .20])}


def generar(tipo, nombre):
    ruta = SALIDA / f"{tipo}-{nombre}.webp"
    dibujar(relieve(tipo), METAL[tipo], 1 if nombre == "a" else -1).save(ruta, quality=80, method=6)
    return f"{ruta.name} {ruta.stat().st_size}"


if __name__ == "__main__":
    SALIDA.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(4) as ex:
        for linea in ex.map(generar, *zip(*[(t, n) for t in METAL for n in "ab"])):
            print(linea)
