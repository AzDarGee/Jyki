# frozen_string_literal: true

class Users::SessionsController < Devise::SessionsController
  before_action :configure_sign_in_params, only: [ :create ]

  # POST /users/sign_in — Zero-redirect Turbo Stream authentication via email or username
  def create
    user_params = params[:user] || {}
    login_identifier = (user_params[:login].presence || user_params[:email].presence || user_params[:username].presence).to_s.strip
    password_input = user_params[:password].to_s

    user = User.find_for_database_authentication(login: login_identifier)

    if user&.valid_password?(password_input)
      sign_in(:user, user)
      project =
        if session[:active_workstation_project_uuid].present?
          Project.find_by(uuid: session[:active_workstation_project_uuid])
        end
      project ||= Project.find_by(name: WorkstationController::WORKSTATION_PROJECT_NAME)
      user_projects = user.accessible_projects.to_a
      user_project_track_counts = Track.where(project_id: user_projects.map(&:id)).group(:project_id).count
      ui_state = user.workstation_ui_preferences(project&.uuid)
      sound_browser_open = ui_state.key?("sound_browser_open") ? ui_state["sound_browser_open"] : true
      right_sidebar_open = ui_state.key?("right_sidebar_open") ? ui_state["right_sidebar_open"] : true
      right_sidebar_tool = ui_state["right_sidebar_tool"].presence || "chat"
      user_sound_library_items = user.sound_library_items.recent_first.to_a
      chat_messages = StudioChatMessage.default_messages_for("project_room")
      crdt_branches = CrdtBranch.default_branches_for(project)
      studio_note = project&.settings_jsonb&.dig("studio_note") || {}

      respond_to do |format|
        format.turbo_stream do
          render turbo_stream: [
            turbo_stream.replace(
              "top_bar_auth_badge",
              partial: "shared/top_bar_auth_badge",
              locals: { current_producer: user }
            ),
            turbo_stream.replace(
              "jyki_project_switcher",
              partial: "workstation/project_switcher",
              locals: {
                project: project,
                user_projects: user_projects,
                user_project_track_counts: user_project_track_counts
              }
            ),
            turbo_stream.replace(
              "jaku_new_project_modal_slot",
              partial: "workstation/new_project_modal"
            ),
            turbo_stream.replace(
              "studio_auth_drawer",
              partial: "shared/studio_auth_drawer",
              locals: {
                current_producer: user,
                resource: user,
                project: project,
                auth_error: nil,
                active_tab: "signin",
                open: false
              }
            ),
            turbo_stream.remove("jyki_sound_browser_toggle"),
            turbo_stream.prepend(
              "jyki_create_sub_nav",
              partial: "workstation/sound_browser_toggle"
            ),
            turbo_stream.remove("jyki_sound_browser"),
            turbo_stream.prepend(
              "jyki_create_workspace",
              partial: "workstation/sound_browser",
              locals: {
                library_items: WorkstationController::DEFAULT_LIBRARY_ITEMS,
                user_sound_library_items: user_sound_library_items,
                ui_state: ui_state.merge("sound_browser_open" => sound_browser_open)
              }
            ),
            turbo_stream.remove("jyki_right_sidebar"),
            turbo_stream.remove("jyki_utility_rail"),
            turbo_stream.append(
              "jaku_stage_body",
              partial: "workstation/sidebar/right_sidebar",
              locals: {
                active_tool: right_sidebar_tool,
                dock_open: right_sidebar_open,
                chat_messages: chat_messages,
                crdt_branches: crdt_branches,
                studio_note: studio_note,
                project: project
              }
            )
          ]
        end
        format.html { redirect_to root_path }
      end
    else
      respond_to do |format|
        format.turbo_stream do
          render turbo_stream: turbo_stream.replace(
            "studio_auth_drawer",
            partial: "shared/studio_auth_drawer",
            locals: {
              current_producer: nil,
              resource: User.new(login: login_identifier),
              auth_error: "Invalid studio username/email or password.",
              active_tab: "signin",
              open: true
            }
          ), status: :unprocessable_content
        end
        format.html do
          render partial: "shared/studio_auth_drawer",
                 locals: {
                   current_producer: nil,
                   resource: User.new(login: login_identifier),
                   auth_error: "Invalid studio username/email or password.",
                   active_tab: "signin",
                   open: true
                 },
                 status: :unprocessable_content
        end
      end
    end
  end

  # DELETE /users/sign_out — Zero-redirect Turbo Stream sign-out in-place
  def destroy
    session.delete(:active_workstation_project_uuid)
    sign_out(:user)
    respond_to do |format|
      format.turbo_stream do
        render turbo_stream: [
          turbo_stream.replace(
            "top_bar_auth_badge",
            partial: "shared/top_bar_auth_badge",
            locals: { current_producer: nil }
          ),
          turbo_stream.replace(
            "jyki_project_switcher",
            partial: "workstation/project_switcher",
            locals: { project: nil, user_projects: [], user_project_track_counts: {} }
          ),
          turbo_stream.replace(
            "jaku_new_project_modal_slot",
            partial: "workstation/new_project_modal"
          ),
          turbo_stream.replace(
            "studio_auth_drawer",
            partial: "shared/studio_auth_drawer",
            locals: {
              current_producer: nil,
              resource: User.new,
              auth_error: nil,
              active_tab: "signup",
              open: false
            }
          ),
          turbo_stream.remove("jyki_right_sidebar"),
          turbo_stream.remove("jyki_utility_rail"),
          turbo_stream.remove("jyki_sound_browser"),
          turbo_stream.remove("jyki_sound_browser_toggle")
        ]
      end
      format.html { redirect_to root_path }
    end
  end

  protected

    def configure_sign_in_params
      devise_parameter_sanitizer.permit(:sign_in, keys: [ :login, :username, :email ])
    end
end
