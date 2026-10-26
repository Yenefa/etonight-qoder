FROM python:3.12-slim
WORKDIR /app
COPY server ./server
COPY data/restaurants.json ./data/restaurants.json
COPY dist ./dist
EXPOSE 8787
VOLUME ["/app/state"]
CMD ["python", "server/main.py", "--host", "0.0.0.0", "--db", "/app/state/rooms.sqlite"]
