"""python -m scripts.print_boards  (requires reportlab and OpenCV)."""
from pathlib import Path

from reportlab.lib.pagesizes import A3, landscape
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas

from app.services.space.calibration import GRID, GRID_DICT, LENS, LENS_DICT, aruco

OUTPUT = Path(__file__).resolve().parents[2] / "docs" / "calibration"


def generate(lens):
    OUTPUT.mkdir(exist_ok=True, parents=True)
    name = "charuco" if lens else "grid"
    pdf = Canvas(str(OUTPUT / f"{name}-a3.pdf"), pagesize=landscape(A3), invariant=True)
    pdf.setTitle(f"Recall / {name} / A3")
    pdf.scale(mm, mm)
    pdf.setFont("Helvetica-Bold", 4)
    label = ("01   /   ChArUco     8 x 5     46 mm square     34 mm marker     DICT_4X4_50" if lens else
             "02   /   ArUco     3 x 2     120 mm marker     14 mm gap     DICT_5X5_100")
    pdf.drawString(16, 284, "RECALL      " + label)
    pdf.setFont("Helvetica", 3.5)
    pdf.drawString(16, 10, "A3 landscape     /     Print at 100% actual size     /     No fit or shrink")
    pdf.drawRightString(298, 10, "100 mm")
    pdf.setLineWidth(.25)
    pdf.line(304, 11, 404, 11)
    for x in (304, 404):
        pdf.line(x, 9, x, 13)
    board, dictionary, cells = (LENS, LENS_DICT, 6) if lens else (GRID, GRID_DICT, 7)
    left, top = (26, 263.5) if lens else (16, 275.5)
    if lens:
        for j in range(5):
            for i in range(8):
                if (i+j) % 2 == 0:
                    pdf.rect(left+i*46, top-(j+1)*46, 46, 46, stroke=0, fill=1)
    for idx, points in zip(board.getIds(), board.getObjPoints()):
        x, y = (points[0, :2] * 1000).round(2)
        side = (34 if lens else 120) / cells
        bits = aruco.generateImageMarker(dictionary, int(idx), cells)
        path = pdf.beginPath()
        for j, row in enumerate(bits):
            for i, bit in enumerate(row):
                if not bit:
                    path.rect(left+float(x)+i*side, top-float(y)-(j+1)*side, side, side)
        pdf.drawPath(path, stroke=0, fill=1)
    pdf.save()


if __name__ == "__main__":
    generate(True)
    generate(False)
