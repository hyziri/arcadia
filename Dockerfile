FROM node:26-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY . .
RUN npm run build

FROM nginx:alpine

RUN printf 'server {\n\
	listen 80;\n\
	root /usr/share/nginx/html;\n\
	index index.html;\n\
	\n\
	location / {\n\
	try_files $uri $uri/ /index.html;\n\
	}\n\
	}\n' > /etc/nginx/conf.d/default.conf

COPY --from=builder /app/build /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
	CMD wget -q --spider http://127.0.0.1/ || exit 1
