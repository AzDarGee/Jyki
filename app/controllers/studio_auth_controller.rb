# frozen_string_literal: true

class StudioAuthController < ApplicationController
  include ProjectAclEnforcement

  before_action :authenticate_user!

  # PATCH /studio_auth/identity — Inline @username update via Turbo Stream
  def update_identity
    identity_params = params.expect(user: [ :username, :display_name ])
    clean_username = identity_params[:username].to_s.strip.sub(/\A@/, "")
    previous_username = current_user.username

    if clean_username.present?
      current_user.username = clean_username
      current_user.display_name = identity_params[:display_name] if identity_params[:display_name].present?
      if current_user.save && previous_username.present? && !previous_username.casecmp?(current_user.username)
        ProjectCollaborator.where("LOWER(username) = ?", previous_username.downcase).find_each do |entry|
          entry.update(username: current_user.username, external_user_id: "usr_#{current_user.username}")
        end
      end
    end

    project = resolve_active_project
    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: [
          turbo_stream.replace(
            "top_bar_auth_badge",
            partial: "shared/top_bar_auth_badge",
            locals: { current_producer: current_user }
          ),
          turbo_stream.replace(
            "studio_auth_drawer",
            partial: "shared/studio_auth_drawer",
            locals: {
              current_producer: current_user,
              resource: current_user,
              project: project,
              auth_error: current_user.errors.full_messages.to_sentence.presence,
              active_auth_tab: "identity",
              open: true
            }
          )
        ]
      end
      format.html { redirect_to root_path }
    end
  end

  # PATCH /studio_auth/role_tier — Live Project Role & Studio Plan Tier update via Turbo Stream
  def update_role_tier
    role_params = params.expect(user: [ :project_role, :studio_plan ])

    if role_params[:project_role].present? && User::PROJECT_ROLES.key?(role_params[:project_role])
      current_user.project_role = role_params[:project_role]
      current_user.role = role_params[:project_role].upcase
    end

    if role_params[:studio_plan].present? && User::STUDIO_PLANS.key?(role_params[:studio_plan])
      current_user.studio_plan = role_params[:studio_plan]
      tier_map = {
        "studio_master" => "studio_master_192_64",
        "producer_pro" => "producer_pro_96_32",
        "indie_creator" => "indie_creator_48_24"
      }
      current_user.studio_plan_tier = tier_map[role_params[:studio_plan]]
    end

    current_user.save
    project = resolve_active_project

    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: [
          turbo_stream.replace(
            "top_bar_auth_badge",
            partial: "shared/top_bar_auth_badge",
            locals: { current_producer: current_user }
          ),
          turbo_stream.replace(
            "studio_auth_drawer",
            partial: "shared/studio_auth_drawer",
            locals: {
              current_producer: current_user,
              resource: current_user,
              project: project,
              auth_error: nil,
              active_auth_tab: "roles_acl",
              open: true
            }
          )
        ]
      end
      format.html { redirect_to root_path }
    end
  end

  # POST /studio_auth/collaborators — Grant collaborator ACL access via Turbo Stream
  def create_collaborator
    project = resolve_active_project
    return unless authorize_project_access!(project, manage_acl: true)

    collab_params = params.expect(collaborator: [ :username, :email, :role ])
    clean_handle = collab_params[:username].to_s.strip.sub(/\A@/, "").downcase
    project_slug = project&.acl_slug || "proj_default"

    @collaborator = ProjectCollaborator.find_or_initialize_by(
      project_slug: project_slug,
      username: clean_handle
    )
    was_existing = @collaborator.persisted?
    matched_user = User.find_by("LOWER(username) = ?", clean_handle)
    @collaborator.email = collab_params[:email].presence || matched_user&.email.presence || "#{clean_handle}@saanskara.studio"
    requested_role = collab_params[:role].to_s.upcase.presence || "EDITOR"
    @collaborator.role = ProjectCollaborator::ACL_ROLES.key?(requested_role) ? requested_role : "EDITOR"
    @collaborator.external_user_id = "usr_#{clean_handle}"
    @collaborator.added_at_label = "Added #{Time.current.utc.strftime('%H:%M')} UTC"

    if @collaborator.save
      broadcast_targets = project ? [ project ] : Project.all.to_a
      broadcast_targets.each do |proj|
        StudioSyncChannel.broadcast_collaborator_added(
          proj,
          @collaborator,
          origin_node_id: params[:client_node_id].presence || request.headers["X-Saanskara-Node-Id"].presence || "rest_api"
        )
      end
    end

    respond_to do |format|
      format.turbo_stream do
        if @collaborator.persisted?
          stream_action =
            if was_existing
              turbo_stream.replace(
                ActionView::RecordIdentifier.dom_id(@collaborator),
                partial: "studio_auth/collaborator",
                locals: { collaborator: @collaborator, can_manage_acl: true, project: project }
              )
            else
              turbo_stream.append(
                "project_collaborators_list",
                partial: "studio_auth/collaborator",
                locals: { collaborator: @collaborator, can_manage_acl: true, project: project }
              )
            end
          render turbo_stream: stream_action
        else
          head :unprocessable_content
        end
      end
      format.json do
        if @collaborator.persisted?
          render json: { ok: true, collaborator: StudioBootstrapper.serialize_collaborator(@collaborator) }, status: :created
        else
          render json: { ok: false, errors: @collaborator.errors.full_messages }, status: :unprocessable_content
        end
      end
      format.html { redirect_to root_path }
    end
  end

  # PATCH /studio_auth/collaborators/:id — Update collaborator ACL role via Turbo Stream
  def update_collaborator
    @collaborator = ProjectCollaborator.find_by(id: params[:id])
    return head :not_found unless @collaborator

    project = Project.find_by(slug: @collaborator.project_slug) || resolve_active_project
    return unless authorize_project_access!(project, manage_acl: true)

    if @collaborator.owner? || (project&.user.present? && @collaborator.matches_user?(project.user))
      return render_project_acl_denied!(status: :unprocessable_content, message: "Project owner role cannot be modified.")
    end

    collab_params = params.expect(collaborator: [ :role ])
    requested_role = collab_params[:role].to_s.upcase
    unless ProjectCollaborator::ACL_ROLES.key?(requested_role)
      return head :unprocessable_content
    end

    @collaborator.update!(role: requested_role)
    if project
      StudioSyncChannel.broadcast_collaborator_added(
        project,
        @collaborator,
        origin_node_id: params[:client_node_id].presence || request.headers["X-Saanskara-Node-Id"].presence || "rest_api"
      )
    end

    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: turbo_stream.replace(
          ActionView::RecordIdentifier.dom_id(@collaborator),
          partial: "studio_auth/collaborator",
          locals: { collaborator: @collaborator, can_manage_acl: true, project: project }
        )
      end
      format.json { render json: { ok: true, collaborator: StudioBootstrapper.serialize_collaborator(@collaborator) } }
      format.html { redirect_to root_path }
    end
  end

  # DELETE /studio_auth/collaborators/:id — Revoke collaborator ACL access via Turbo Stream
  def destroy_collaborator
    @collaborator = ProjectCollaborator.find_by(id: params[:id])
    project = (@collaborator ? Project.find_by(slug: @collaborator.project_slug) : nil) || resolve_active_project
    return unless authorize_project_access!(project, manage_acl: true)

    if @collaborator && (@collaborator.owner? || (project&.user.present? && @collaborator.matches_user?(project.user)))
      return render_project_acl_denied!(status: :unprocessable_content, message: "Project owner cannot be removed from the collaborator ACL.")
    end

    dom_target = @collaborator ? ActionView::RecordIdentifier.dom_id(@collaborator) : nil
    collab_id = @collaborator&.id
    collab_username = @collaborator&.username
    if @collaborator&.destroy
      broadcast_targets = project ? [ project ] : Project.all.to_a
      broadcast_targets.each do |proj|
        StudioSyncChannel.broadcast_collaborator_removed(
          proj,
          collaborator_id: collab_id,
          username: collab_username,
          origin_node_id: params[:client_node_id].presence || request.headers["X-Saanskara-Node-Id"].presence || "rest_api"
        )
      end
    end

    respond_to do |format|
      format.turbo_stream do
        if dom_target
          render turbo_stream: turbo_stream.remove(dom_target)
        else
          head :ok
        end
      end
      format.json { render json: { ok: true, id: collab_id, username: collab_username } }
      format.html { redirect_to root_path }
    end
  end

  private

    def resolve_active_project
      if params[:project_id].present?
        found = Project.find_by(id: params[:project_id])
        return found if found
      end
      if params[:project_uuid].present?
        found = Project.find_by(uuid: params[:project_uuid])
        return found if found
      end
      if params[:project_slug].present?
        found = Project.find_by(slug: params[:project_slug])
        return found if found
      end

      Project.find_by(name: WorkstationController::WORKSTATION_PROJECT_NAME) || Project.order(:id).first
    end
end
