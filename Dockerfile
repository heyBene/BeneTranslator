FROM ubuntu:24.04
ARG UBUNTU_MIRROR
ARG PIP_INDEX_URL
ARG GPU_BACKEND=vulkan
RUN if [ -n "$UBUNTU_MIRROR" ]; then sed -i -E "s@http://(archive|security).ubuntu.com/ubuntu/?@$UBUNTU_MIRROR/@g" /etc/apt/sources.list.d/ubuntu.sources; fi \
    && apt-get update && apt-get install --no-install-recommends -y ca-certificates libgomp1 libcurl4 python3-venv \
    $(if [ "$GPU_BACKEND" = vulkan ]; then echo libvulkan1 mesa-vulkan-drivers; fi) \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN python3 -m venv env && env/bin/pip install --no-cache-dir -r requirements.txt
COPY common.py worker.py speakers.py ./
COPY web/ web/
ENV LD_LIBRARY_PATH=/app/bin
USER 1000
CMD ["env/bin/python","worker.py"]
