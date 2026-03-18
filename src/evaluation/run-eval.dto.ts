import {
  IsOptional,
  IsString,
  IsArray,
  IsNumber,
  IsIn,
  Min,
  Max,
} from 'class-validator';

export class RunEvalDto {
  @IsOptional()
  @IsString()
  version?: string;

  @IsOptional()
  @IsString()
  model?: string;

  @IsOptional()
  @IsIn(['factual', 'reasoning', 'retrieval', 'summarization', 'code', 'general'])
  category?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  caseIds?: string[];

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  limit?: number;
}
