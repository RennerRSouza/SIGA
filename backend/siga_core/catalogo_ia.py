import json
from pathlib import Path

CLASSES_IA = (
    {'codigo': 'gradil', 'nome': 'Gradil', 'modelo': 'yolo', 'rotulo': 'Gradil'},
    {'codigo': 'mesa_bistro', 'nome': 'Bistrô Marrom', 'modelo': 'yolo', 'rotulo': 'table_joint'},
    {'codigo': 'black_fold_table', 'nome': 'Bistrô Preto', 'modelo': 'yolo', 'rotulo': 'Black-Fold-Table'},
    *json.loads(Path(__file__).with_name('efficientdet_classes.json').read_text(encoding='utf-8')),
)
CLASSES_POR_CODIGO = {classe['codigo']: classe for classe in CLASSES_IA}
