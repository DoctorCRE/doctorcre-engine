begin;
set search_path = next, public;

revoke insert, update on portal_property_reaction, portal_tour_response from client_portal;
drop policy if exists portal_reaction_insert on portal_property_reaction;
drop policy if exists portal_reaction_update on portal_property_reaction;
drop policy if exists portal_tour_response_insert on portal_tour_response;
drop policy if exists portal_tour_response_update on portal_tour_response;
commit;
