import { Module } from '@nestjs/common';
import { EvaluationController } from './evaluation.controller';
import { EvalRunner } from '../runners/eval-runner.service';
import { EvalStorageService } from '../runners/eval-storage.service';
import { GEvalScorer } from '../scorers/geval.scorer';
import { RAGASScorer } from '../scorers/ragas.scorer';

@Module({
  controllers: [EvaluationController],
  providers: [
    EvalRunner,
    EvalStorageService,
    GEvalScorer,
    RAGASScorer,
  ],
  exports: [EvalRunner, EvalStorageService],
})
export class EvaluationModule {}
