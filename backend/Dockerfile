FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY data/rivers_catalog.json data/rivers_geo.json ./data/
RUN mkdir -p /app/state

ENV RIOS_DB_PATH=/app/state/rios.db

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
