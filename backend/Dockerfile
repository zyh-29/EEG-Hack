# Recall backend: CPU container for a free Hugging Face Docker Space (or any
# Docker host). Build context: backend/.
#   docker build -t recall-backend backend
#   docker run -p 7860:7860 --env-file backend/.env recall-backend
FROM python:3.12-slim

# git: CLIP installs from GitHub. libgl/libglib: OpenCV (ultralytics).
RUN apt-get update \
 && apt-get install -y --no-install-recommends git libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

# Hugging Face Spaces run the container as uid 1000; everything it writes
# (models, caches, local data) lives under its home.
RUN useradd -m -u 1000 user
USER user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    APP_ENV=production \
    STORAGE_MODE=supabase \
    VISION_MODE=yolo_world \
    VISION_DEVICE=cpu \
    VISION_MODELS_DIR=/home/user/models \
    LOCAL_DATA_DIR=/home/user/data \
    YOLO_CONFIG_DIR=/home/user/.config/Ultralytics \
    PORT=7860
WORKDIR /home/user/app

# CPU-only PyTorch (the default Linux wheel bundles ~3 GB of CUDA libraries).
COPY --chown=user requirements.txt requirements-vision.txt ./
RUN pip install --user -r requirements-vision.txt \
      --extra-index-url https://download.pytorch.org/whl/cpu

COPY --chown=user app ./app
COPY --chown=user scripts ./scripts

# Download every model at build time (YOLO-World x, CLIP, DINOv2, Depth
# Anything 3: ~700 MB) so a
# restart doesn't fetch them again and the first request isn't slow.
RUN python scripts/warm_models.py

EXPOSE 7860
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
