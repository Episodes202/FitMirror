from pathlib import Path
import os
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")
os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", "8388608")
DATA_DIR = Path(os.environ.get("FITMIRROR_DATA_DIR", ROOT / "data")).resolve()
MODEL_PATH = Path(
    os.environ.get("FITMIRROR_MODEL_PATH", ROOT / "models" / "pose_landmarker_lite.task")
).resolve()
API_TOKEN = os.environ.get("FITMIRROR_API_TOKEN", "")
# Browser origins are explicit. Never trust the request Host to expand this list:
# that would make DNS rebinding/cross-site access possible on a local service.
_local_port = os.environ.get("PORT", "8000")
ALLOWED_ORIGINS = sorted(
    {
        f"http://127.0.0.1:{_local_port}",
        f"http://localhost:{_local_port}",
        f"http://[::1]:{_local_port}",
        *(
            origin.strip().rstrip("/")
            for origin in os.environ.get("FITMIRROR_ALLOWED_ORIGINS", "").split(",")
            if origin.strip() and origin.strip() not in ("*", "null")
        ),
    }
)
MAX_ACTIVE_SESSIONS = 8
MAX_FRAMES = 36000
MAX_DURATION_SECONDS = 1200
MAX_UPLOAD_BYTES = 120 * 1024 * 1024
MAX_IMAGE_BYTES = 12 * 1024 * 1024
SESSION_IDLE_SECONDS = 1800
METHOD_VERSION = "fitmirror-1.0.0-provisional"
EXERCISES = [
    {
        "id": "squat",
        "name": "深蹲",
        "views": ["side", "front"],
        "description": "侧面观察深度与躯干，正面观察膝盖内扣；分机位评价。",
        "targets": ["完整周期次数", "阶段反馈", "动作幅度"],
        "camera_tip": "全身入镜，摄像头固定在髋部附近高度，侧面或正面分别拍摄。",
    },
    {
        "id": "pushup",
        "name": "俯卧撑",
        "views": ["side"],
        "description": "完整起落计数，观察下降幅度、塌腰和身体稳定性。",
        "targets": ["完整周期次数", "下降幅度", "身体稳定性"],
        "camera_tip": "摄像头放在身体侧面，肩、肘、髋、踝保持完整入镜。",
    },
    {
        "id": "plank",
        "name": "平板支撑",
        "views": ["side"],
        "description": "按可靠且姿态有效的时间累计，姿态问题与时长目标分开呈现。",
        "targets": ["有效保持时间", "臀部过高", "腰部下沉"],
        "camera_tip": "摄像头固定在身体侧面，肩、髋和双脚均在画面内。",
    },
]
DEFAULT_SETTINGS = {
    "voice_enabled": True,
    "mirror": True,
    "reminder_seconds": 30,
    "quality_threshold": 0.65,
    "target_reps": 5,
    "target_seconds": 30,
    "active_calibration_id": None,
}
