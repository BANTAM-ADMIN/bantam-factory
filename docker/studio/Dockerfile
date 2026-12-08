FROM node:22-alpine
RUN apk add --no-cache chromium font-noto
RUN apk add --no-cache font-noto-emoji
ENV HOME=/tmp
USER node
COPY browser.mjs capture.mjs controls.mjs /opt/studio/
ENTRYPOINT ["node","/opt/studio/browser.mjs"]
