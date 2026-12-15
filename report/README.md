# 结题报告

[阅读 PDF](main.pdf)　[LaTeX 主文件](main.tex)　[重建图表](figures.py)　[回到项目](../README.md)

报告按组署名。覆盖问题定义、系统架构、特征与时序方法、验证设计、对照、误差迭代、软件回归、局限和参考文献。第 7 页为本次合成结果，第 8 页使用已有公开数据集标定记录，第 10 页单列已有单次真机记录和待做验证。

## 编译

完整克隆仓库，切到 `report` 后运行。主文件使用 UTF-8、ctexart、XeLaTeX。参考文献写在主文件内，无需 BibTeX。Windows 默认使用系统中文字体。

```bash
xelatex -interaction=nonstopmode -halt-on-error main.tex
xelatex -interaction=nonstopmode -halt-on-error main.tex
```

Linux 或 macOS 可使用带中文支持的 TeX Live 和 Fandol 字体。使用下列命令两次。

```bash
xelatex -jobname=main '\def\UseFandol{1}\input{main.tex}'
```

源文件引用 `figures/` 以及仓库中的 `../demos/web-report.png`、`../docs/assets/fitmirror-banner.png` 和 `../docs/assets/repository.png`。预生成图可直接编译。字体替换后换行和分页可能略有变化。

## 图表与证据

- 图 1 和图 2 从 `node demos/export.cjs --full` 输出提取端侧轨迹，覆盖 405 帧深蹲和 300 帧平板支撑。
- 图 3 读取 [summary.json](../docs/evidence/summary.json)。逐场景对照见 [synthetic.csv](../docs/evidence/synthetic.csv)。
- 图 4 读取 [门槛调整](../docs/evidence/threshold-calibration-eval.txt)和[站距规则](../docs/evidence/new-rules-eval.txt)的历史摘要。原始数据未随仓库分发。
- 图 5 是 [Web 实录](../demos/04-web.mp4) 同次运行的报告页。

重建图 1 至图 4 需 Node.js 22+、Python 3.12、matplotlib 和 numpy。在仓库根目录执行 `python report/figures.py`。默认使用 Windows 微软雅黑，其他系统将 `FITMIRROR_FONT` 设为本地中文字体文件的路径。重建程序不改评测结果。
