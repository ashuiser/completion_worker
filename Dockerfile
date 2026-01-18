FROM public.ecr.aws/lambda/nodejs:24 AS tsbuild

WORKDIR ${LAMBDA_TASK_ROOT}

COPY package*.json ./
RUN npm install
COPY tsconfig.json ./
COPY index.ts ./
RUN npm run build

FROM public.ecr.aws/lambda/nodejs:24 AS final

WORKDIR ${LAMBDA_TASK_ROOT}

COPY package*.json ./
RUN npm install --omit=dev

COPY dist/index.js ./

CMD ["index.main"]