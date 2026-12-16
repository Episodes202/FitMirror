# FitMirror 三类动作的公开视频实验

先看 [五页实验报告](analysis-output/supplement.pdf)、[误差案例与讲稿](analysis-output/analysis-report.md)、[统计口径](analysis-output/stats-appendix.md) 和 [回放协议](protocol.md)。完整报告 PDF 与 LaTeX 源码另行提供。

## 只核对数字

在本目录运行 `python verify.py`，只用 Python 标准库和包内统计表即可复算主要结果。报告前 3 页使用 CFRep 裁判标注。后 2 页使用 AI 画面复核，详见 [俯卧撑和平板支撑的协议](extra/protocol.md)。实验程序和表格分别保存在本目录和 extra 目录。不随包分发原片。

## 从原始视频重新运行

如从仓库直接运行，请先将本目录复制到仓库外的工作区，并用环境变量 FITMIRROR_REPO 指向实验所用的代码检出目录。以下示例在工作区单独检出实验版本。准备 Node.js 22+、Python 3.12 与 Git。以下命令在复现包根目录执行，在虚拟环境中安装依赖。若已检出相同版本，可以直接将环境变量 FITMIRROR_REPO 设为仓库根目录的绝对路径。

```bash
git clone https://github.com/Episodes202/FitMirror.git ../FitMirror-Final
git -C ../FitMirror-Final checkout --detach 9c2cade7854dbe1541f94e4fa85fa291a1069f16
python -m pip install -r ../FitMirror-Final/Server/requirements.txt matplotlib
python acquire.py
python extract.py
python evaluate.py
python summarize.py
python extra/download.py
python extra/read.py
python extra/run.py
python extra/plot.py
python verify.py
```

本次使用 Windows 和微软雅黑。其他系统可将 FITMIRROR_FONT 指向中文字体文件。CPU 提取并发 5 个进程，每段独立加载 Lite。若已有同一配置提取的本地缓存，extract.py 会复用。更换模型时应使用全新工作目录。复算会重写 CSV、审计信息和图表，归档 PDF 与说明不会自动更新。需要重排时在 analysis-output 下用 XeLaTeX 编译 supplement.tex 两次。

acquire.py 从 [CFRep](https://github.com/lc-leonardo/CFRep/tree/38094763b71f57945ca4e409f241892d15c4a32c) 固定版本获取 CSV、22 段原视频及相应的逐次标注文件。数据来源为 Alves、Li 和 Xu 的 CFRep。请按原发布者的使用条件获取资料。视频、源标注文件、参与者代号、姿态坐标和缓存均不随包分发。请保持 private/ 和 derived/ 在本机，不上传其内容。

按源视频文件名排序后在每个机位内依次编号，S、F、D 分别指侧面、正面和斜向。代码只将时间和姿态输入送入分析，不把文件名中的次数提供给引擎。本包只含匿名化派生统计、计算脚本和图表。
额外两类使用 [Hasyim Abdillah 的 Workout/Exercises Video](https://www.kaggle.com/datasets/hasyimabdillah/workoutfitness-video) 第 5 版，数据集页面列明 CC BY-NC-SA 4.0，详见 [数据来源与复核方法](extra/protocol.md)。网络获取失败时可按 video-list.json 所列文件名从第 5 版获取，保留原有目录置于 extra/video 下，再运行下载脚本核验散列。只跑新增两类时可跳过 acquire.py 至 summarize.py。保持 extra/video、extra/cache 和 extra/review 在本机。

重新绘图后可将 extra/results/figures 下 pushup.png 和 plank.png 分别复制到 analysis-output/figures 并更名 video-pushup.png 和 video-plank.png，以刷新附录图 4 和图 5。重新提取时，解码和推理环境差异可能导致小幅变化。verify.py 用于核对本次归档值，若触发断言请保留新结果并逐段比较。
