FROM node:22-alpine AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
ARG POMODORO_RELEASE_VERSION
ENV POMODORO_RELEASE_VERSION=${POMODORO_RELEASE_VERSION}
RUN npm run build

FROM nginx:alpine

ARG POMODORO_RELEASE_VERSION
ARG POMODORO_SOURCE_SHA
LABEL org.opencontainers.image.version="v${POMODORO_RELEASE_VERSION}" \
      org.opencontainers.image.revision="${POMODORO_SOURCE_SHA}"

COPY --from=build /app/dist/ /usr/share/nginx/html/

EXPOSE 80
