# frozen_string_literal: true

Rails.application.routes.draw do
  devise_for :users, controllers: {
    sessions: "users/sessions",
    registrations: "users/registrations",
    omniauth_callbacks: "users/omniauth_callbacks"
  }

  # Reveal health status on /up that returns 200 if the app boots with no exceptions, otherwise 500.
  get "up" => "rails/health#show", as: :rails_health_check

  # Render dynamic PWA files from app/views/pwa/*
  get "service-worker" => "rails/pwa#service_worker", as: :pwa_service_worker
  get "manifest" => "rails/pwa#manifest", as: :pwa_manifest

  # Stateless SPA Turbo Stream & JSON endpoints (never push browser URL history)
  scope :workstation, controller: :workstation do
    post "tracks", action: :create_track, as: :workstation_tracks
    delete "tracks/:id", action: :destroy_track, as: :workstation_track
    patch "mixer", action: :update_mixer, as: :workstation_mixer
    patch "master_out", action: :update_master_out, as: :workstation_master_out
    patch "timeline", action: :update_timeline, as: :workstation_timeline
    patch "ui_state", action: :update_ui_state, as: :workstation_ui_state
    post "ai_analysis", action: :ai_analysis, as: :workstation_ai_analysis
  end

  namespace :workstation do
    resource :dsp, only: [ :show ], controller: "dsp" do
      post :evaluate
      post :process, action: :process_audio
    end
    resources :sound_library_items, only: [ :create, :destroy ]
    resources :projects, only: [ :index, :create, :update, :destroy ] do
      member do
        post :switch
      end
    end
  end

  # Studio Auth RBAC, Identity & Project Collaborator ACL Turbo Stream endpoints
  scope :studio_auth, controller: :studio_auth do
    patch "identity", action: :update_identity, as: :studio_auth_identity
    patch "role_tier", action: :update_role_tier, as: :studio_auth_role_tier
    post "collaborators", action: :create_collaborator, as: :studio_auth_collaborators
    patch "collaborators/:id", action: :update_collaborator
    delete "collaborators/:id", action: :destroy_collaborator, as: :studio_auth_collaborator
  end

  # Dockable Right-Side Utility Sidebar (Chat / DM, CRDT Branches, Remote, Studio Notes)
  post "studio_chat_messages" => "right_sidebar#create_message", as: :studio_chat_messages
  scope :right_sidebar, controller: :right_sidebar do
    post "branches", action: :commit_branch, as: :right_sidebar_branches
    post "branches/:id/checkout", action: :checkout_branch, as: :checkout_right_sidebar_branch
    post "refresh_telemetry", action: :refresh_telemetry, as: :right_sidebar_refresh_telemetry
    post "save_note", action: :save_note, as: :right_sidebar_save_note
  end

  # Core DAW & 6-Deck DJ PostgreSQL Persistence Endpoints
  resources :projects, only: [ :show, :update ] do
    resources :tracks, only: [ :create, :update, :destroy ]
  end
  resources :tracks, only: [ :update, :destroy ] do
    resources :track_clips, only: [ :create, :update, :destroy ]
  end
  resources :track_clips, only: [ :update, :destroy ]

  # Workstation & Studio tab route
  get "workstation" => "workstation#index", as: :workstation
  get "studio" => "workstation#studio", as: :studio

  # Defines the root path route ("/") — Jaku by Saanskara Studios SPA Workstation
  root "workstation#index"

  resource :spanda_simulator, only: [ :show ]
end
