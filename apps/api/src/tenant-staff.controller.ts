import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Req,
  UnauthorizedException,
} from '@nestjs/common'
import { RequireTenantFeature, RequireTenantOwner } from './authz.decorator'
import {
  CreateTenantStaffDto,
  UpdateTenantStaffDto,
} from './tenant-staff.dto'
import { TenantStaffService } from './tenant-staff.service'

interface TenantStaffRequest {
  user?: { userId?: unknown }
}

@Controller('tenants/:tenantId/staff')
@RequireTenantFeature('staff')
export class TenantStaffController {
  constructor(private readonly staff: TenantStaffService) {}

  @RequireTenantOwner()
  @Get()
  list(
    @Req() request: TenantStaffRequest,
    @Param('tenantId') tenantId: string,
  ) {
    return this.staff.listStaff(this.requireActorId(request), tenantId)
  }

  @RequireTenantOwner()
  @Get('permissions')
  permissions(
    @Req() request: TenantStaffRequest,
    @Param('tenantId') tenantId: string,
  ) {
    return this.staff.listPermissionOptions(
      this.requireActorId(request),
      tenantId,
    )
  }

  @RequireTenantOwner()
  @Post()
  create(
    @Req() request: TenantStaffRequest,
    @Param('tenantId') tenantId: string,
    @Body() input: CreateTenantStaffDto,
  ) {
    return this.staff.createStaff(
      this.requireActorId(request),
      tenantId,
      input,
    )
  }

  @RequireTenantOwner()
  @Put(':membershipId')
  update(
    @Req() request: TenantStaffRequest,
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @Body() input: UpdateTenantStaffDto,
  ) {
    return this.staff.updateStaff(
      this.requireActorId(request),
      tenantId,
      membershipId,
      input,
    )
  }

  @RequireTenantOwner()
  @Delete(':membershipId')
  remove(
    @Req() request: TenantStaffRequest,
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
  ) {
    return this.staff.removeStaff(
      this.requireActorId(request),
      tenantId,
      membershipId,
    )
  }

  private requireActorId(request: TenantStaffRequest): string {
    const userId = request.user?.userId
    if (typeof userId !== 'string' || userId.length === 0) {
      throw new UnauthorizedException('Authenticated user is required')
    }
    return userId
  }
}
